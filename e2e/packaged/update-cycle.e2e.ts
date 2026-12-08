import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, waitForInteractive } from '@forge/perf';
import { FakeGitHubReleases, startFakeGitHubReleases } from '../helpers/fake-github-releases.js';
import { createWorkspace, infoPlist, launchPackaged, packageApp, packagedAppPath, PackagedApp, PRODUCT_NAME } from './packaged-app.js';

/**
 * Stage 7: the full update cycle on real packaged apps (docs/stage7-design.md «Инсталляторы», «Автообновление»).
 *   1. `yarn package:mac --dir --version 0.0.1` → copied into a temp "Applications" folder (the installed app);
 *      `yarn package:mac --version 0.0.2 --target zip` → the release: electron-builder's own zip and latest-mac.yml;
 *   2. a local fake GitHub Releases API (e2e/helpers/fake-github-releases.ts) serves 0.0.2;
 *   3. the installed 0.0.1 runs: Check for Updates… → Download (sha512, codesign) → Restart to Update: it quits, the
 *      swap script replaces the bundle at the same path;
 *   4. the bundle there is now a valid signed 0.0.2, and it starts as 0.0.2 with the same profile.
 * The relaunch by the swap script (`open -n`) is turned off (FORGE_UPDATE_TEST_RELAUNCH=0): LaunchServices starts the
 * app without this test's environment, i.e. with the user's real profile (~/.forge, user data). The test relaunches
 * the swapped bundle itself; `open -n` is covered by e2e/stage7-updater.e2e.ts on a fake bundle.
 * Needs a production build (`yarn build`); packages twice (~1 min).
 */

const OLD_VERSION = '0.0.1';
const NEW_VERSION = '0.0.2';
const ARCH = process.arch;

/** The visible toast with `text` (a user check and the state push may both add one; the notification center keeps hidden copies). */
function notification(page: Page, text: string | RegExp): ReturnType<Page['locator']> {
    return page.locator('.theia-notification-list-item', { hasText: text }).filter({ visible: true }).first();
}

async function runCommand(page: Page, label: string): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    await expect(async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click({ timeout: 30_000 });
    await expect(palette).toBeHidden();
}

test('packaged app updates itself: 0.0.1 → 0.0.2 from a fake GitHub release', async () => {
    test.setTimeout(900_000);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-update-cycle-')));
    const applications = path.join(root, 'Applications');
    const installed = path.join(applications, `${PRODUCT_NAME}.app`);
    const profileDir = path.join(root, 'profile');
    const workspace = createWorkspace('update-cycle');
    let github: FakeGitHubReleases | undefined;
    let launched: PackagedApp | undefined;
    try {
        // 1. The installed 0.0.1 and the 0.0.2 release.
        const oldBuild = path.join(root, 'build-old');
        packageApp(['--dir', '--version', OLD_VERSION, '--output', oldBuild]);
        fs.mkdirSync(applications);
        execFileSync('ditto', [packagedAppPath(ARCH, oldBuild), installed]);
        expect(infoPlist(installed, 'CFBundleShortVersionString')).toBe(OLD_VERSION);

        const release = path.join(root, 'release');
        packageApp(['--version', NEW_VERSION, '--target', 'zip', '--output', release]);
        const zipName = `Forge-IDE-${NEW_VERSION}-mac-${ARCH}.zip`;
        const feed = fs.readFileSync(path.join(release, 'latest-mac.yml'), 'utf8');
        expect(feed).toContain(`version: ${NEW_VERSION}`);
        expect(feed).toContain(`url: ${zipName}`);

        // 2. The fake GitHub serves electron-builder's artifacts as they would be uploaded.
        github = await startFakeGitHubReleases();
        github.setRelease({
            tag: `v${NEW_VERSION}`,
            body: `Forge IDE ${NEW_VERSION}`,
            assets: [
                { name: zipName, file: path.join(release, zipName) },
                { name: 'latest-mac.yml', file: path.join(release, 'latest-mac.yml') }
            ]
        });

        // 3. Run the installed 0.0.1 and update it.
        const env = { ...github.env, FORGE_UPDATE_TEST_RELAUNCH: '0' };
        const settings = { 'forge.update.checkAutomatically': false };
        launched = await launchPackaged({ appBundle: installed, workspace, profileDir, settings, env });
        await waitForInteractive(launched.window);
        expect(await launched.app.evaluate(({ app }) => app.getVersion())).toBe(OLD_VERSION);
        const page = launched.window;

        await runCommand(page, 'Check for Updates');
        const available = notification(page, `Forge IDE ${NEW_VERSION} is available`);
        await expect(available).toBeVisible({ timeout: 30_000 });
        await available.locator('button[data-action="Download"]').click();
        const ready = notification(page, `Forge IDE ${NEW_VERSION} is ready to install`);
        await expect(ready).toBeVisible({ timeout: 180_000 });
        expect(github.requests).toEqual(expect.arrayContaining([
            `/repos/${github.repository}/releases/latest`,
            `/assets/v${NEW_VERSION}/latest-mac.yml`,
            `/assets/v${NEW_VERSION}/${zipName}`
        ]));

        const exited = new Promise<void>(resolve => launched!.app.process().once('exit', () => resolve()));
        await ready.locator('button[data-action="Restart to Update"]').click();
        await exited;
        await killForge(launched);
        launched = undefined;

        // 4. Same path, new version, still a valid signature; the staging folder is gone.
        await expect.poll(() => {
            try {
                return infoPlist(installed, 'CFBundleShortVersionString');
            } catch {
                return 'missing';
            }
        }, { timeout: 60_000 }).toBe(NEW_VERSION);
        execFileSync('codesign', ['--verify', '--deep', '--strict', installed]);
        await expect.poll(() => fs.readdirSync(applications), { timeout: 30_000 }).toEqual([`${PRODUCT_NAME}.app`]);

        launched = await launchPackaged({ appBundle: installed, workspace, profileDir, settings, env });
        await waitForInteractive(launched.window);
        expect(await launched.app.evaluate(({ app }) => app.getVersion())).toBe(NEW_VERSION);
        expect(fs.realpathSync(await launched.app.evaluate(({ app }) => app.getPath('exe'))))
            .toBe(fs.realpathSync(path.join(installed, 'Contents', 'MacOS', PRODUCT_NAME)));
    } finally {
        if (launched) {
            await killForge(launched);
        }
        await github?.close();
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
