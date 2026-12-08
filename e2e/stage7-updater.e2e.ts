import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { APP_DIR, killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';
import { createFakeAppBundle, zipAppBundle } from '@forge/updater/lib/node/fake-app-bundle';
import { FakeGitHubReleases, releaseFromFiles, startFakeGitHubReleases } from './helpers/fake-github-releases.js';

/**
 * Stage 7 auto-update (docs/stage7-design.md «Автообновление»), on the development build with a local fake
 * GitHub Releases API (e2e/helpers/fake-github-releases.ts):
 *  1. not configured (no repository) → «Check for Updates…» says so;
 *  2. no release → error, same version → up to date, newer version with a wrong sha512 → Download → error;
 *  3. newer version → available → Download → sha512 + codesign verified → ready → Restart to Update: the app quits,
 *     the swap script replaces a fake `Forge IDE.app` (FORGE_UPDATE_TEST_TARGET_APP) and relaunches it.
 * The update zips are real: a tiny ad-hoc signed bundle zipped with `ditto -c -k --keepParent`.
 * Main process hook: globalThis.__forgeUpdaterTest (packages/updater/src/electron-main/forge-updater-main.ts).
 */

interface UpdaterHook {
    state(): { kind: string; message?: string; version?: string; installBlockedReason?: string };
}

const CURRENT_VERSION = String(JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version);
const NEWER_VERSION = (() => {
    const [major, minor, patch] = CURRENT_VERSION.split(/[-+]/)[0].split('.').map(Number);
    return `${major}.${minor}.${patch + 1}`;
})();
const ARCH = process.arch;

interface Fixture {
    readonly root: string;
    readonly workspace: string;
    /** The "installed" bundle the update replaces. */
    readonly target: string;
    /** Each launch of a fake bundle appends `launched <version>` here. */
    readonly marker: string;
    /** Real update zip of NEWER_VERSION. */
    readonly zip: string;
}

function createFixture(): Fixture {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-updater-')));
    const workspace = path.join(root, 'work');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'readme.md'), '# updater e2e\n');
    const marker = path.join(root, 'launched.txt');
    const target = createFakeAppBundle(path.join(root, 'Applications'), { version: CURRENT_VERSION, launchMarker: marker });
    const built = createFakeAppBundle(path.join(root, 'build'), { version: NEWER_VERSION, launchMarker: marker });
    const zip = zipAppBundle(built, path.join(root, 'dist', `Forge-IDE-${NEWER_VERSION}-mac-${ARCH}.zip`));
    return { root, workspace, target, marker, zip };
}

async function launch(fixture: Fixture, env: Record<string, string>): Promise<LaunchedApp> {
    const launched = await launchForge({
        workspace: fixture.workspace,
        plugins: false,
        settings: { 'forge.update.checkAutomatically': false },
        env
    });
    await waitForInteractive(launched.window);
    return launched;
}

async function runCommand(page: Page, label: string): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    await expect(async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click({ timeout: 15_000 });
    await expect(palette).toBeHidden();
}

/** A notification toast (the notification center keeps hidden copies of the same items). */
const TOAST = '.theia-notification-toasts .theia-notification-list-item';

function notification(page: Page, text: string | RegExp): ReturnType<Page['locator']> {
    return page.locator(TOAST, { hasText: text });
}

async function clearNotifications(page: Page): Promise<void> {
    await runCommand(page, 'Clear All Notifications');
    await expect(page.locator(TOAST)).toHaveCount(0, { timeout: 10_000 });
}

async function updaterState(launched: LaunchedApp): Promise<ReturnType<UpdaterHook['state']>> {
    return launched.app.evaluate(() => (globalThis as { __forgeUpdaterTest?: UpdaterHook }).__forgeUpdaterTest!.state());
}

function plistVersion(app: string): string | undefined {
    const plist = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
    return /<key>CFBundleShortVersionString<\/key><string>([^<]+)<\/string>/.exec(plist)?.[1];
}

test.describe('stage 7: auto-update', () => {

    let fixture: Fixture;
    let github: FakeGitHubReleases;
    let launched: LaunchedApp | undefined;

    test.beforeEach(async () => {
        fixture = createFixture();
        github = await startFakeGitHubReleases();
    });

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
        await github.close();
        fs.rmSync(fixture.root, { recursive: true, force: true });
    });

    test('1. not configured: Check for Updates… explains it', async () => {
        launched = await launch(fixture, {});
        const page = launched.window;
        await runCommand(page, 'Check for Updates');
        await expect(notification(page, 'Updates are not configured')).toBeVisible({ timeout: 15_000 });
        expect((await updaterState(launched)).kind).toBe('disabled');
        expect(github.requests).toEqual([]);
    });

    test('2. no release, up to date, wrong sha512', async () => {
        launched = await launch(fixture, { ...github.env, FORGE_UPDATE_TEST_TARGET_APP: fixture.target });
        const page = launched.window;

        github.setRelease(undefined);
        await runCommand(page, 'Check for Updates');
        await expect(notification(page, 'no published release found')).toBeVisible({ timeout: 15_000 });
        expect((await updaterState(launched)).kind).toBe('error');
        await clearNotifications(page);

        const same = createFakeAppBundle(path.join(fixture.root, 'same'), { version: CURRENT_VERSION });
        github.setRelease(releaseFromFiles(CURRENT_VERSION, [zipAppBundle(same, path.join(fixture.root, 'same-dist', `Forge-IDE-${CURRENT_VERSION}-mac-${ARCH}.zip`))]));
        await runCommand(page, 'Check for Updates');
        await expect(notification(page, `Forge IDE is up to date (${CURRENT_VERSION})`)).toBeVisible({ timeout: 15_000 });
        expect((await updaterState(launched)).kind).toBe('up-to-date');
        await clearNotifications(page);

        const wrongSha = Buffer.alloc(64, 1).toString('base64');
        github.setRelease(releaseFromFiles(NEWER_VERSION, [fixture.zip], { sha512: wrongSha }));
        await runCommand(page, 'Check for Updates');
        const available = notification(page, `Forge IDE ${NEWER_VERSION} is available`);
        await expect(available).toBeVisible({ timeout: 15_000 });
        await available.locator('button[data-action="Download"]').click();
        await expect(notification(page, 'SHA-512 checksum mismatch')).toBeVisible({ timeout: 30_000 });
        const state = await updaterState(launched);
        expect(state.kind).toBe('error');
        expect(state.message).toContain(`Verification of Forge IDE ${NEWER_VERSION} failed`);
        // Nothing was installed and the rejected download is gone.
        expect(plistVersion(fixture.target)).toBe(CURRENT_VERSION);
        expect(fs.readdirSync(path.join(fixture.root, 'Applications', '.Forge IDE.update'))).toEqual([]);
        await expect(page.locator('.forge-update-status')).toHaveCount(0);
    });

    test('3. available → download → verified → ready → Restart to Update swaps the bundle', async () => {
        github.setRelease(releaseFromFiles(NEWER_VERSION, [fixture.zip]));
        launched = await launch(fixture, { ...github.env, FORGE_UPDATE_TEST_TARGET_APP: fixture.target });
        const page = launched.window;

        await runCommand(page, 'Check for Updates');
        const available = notification(page, `Forge IDE ${NEWER_VERSION} is available`);
        await expect(available).toBeVisible({ timeout: 15_000 });
        await expect(available.locator('button[data-action="Release Notes"]')).toBeVisible();
        expect((await updaterState(launched)).kind).toBe('available');
        await available.locator('button[data-action="Download"]').click();

        const ready = notification(page, `Forge IDE ${NEWER_VERSION} is ready to install`);
        await expect(ready).toBeVisible({ timeout: 60_000 });
        expect(await updaterState(launched)).toMatchObject({ kind: 'ready', version: NEWER_VERSION });
        await expect(page.locator('.forge-update-status')).toContainText('Restart to Update');
        const staged = path.join(fixture.root, 'Applications', '.Forge IDE.update', 'app', 'Forge IDE.app');
        expect(plistVersion(staged)).toBe(NEWER_VERSION);
        // GitHub-like flow: API, feed, then the zip through the download redirect.
        expect(github.requests).toEqual(expect.arrayContaining([
            `/repos/${github.repository}/releases/latest`,
            `/${github.repository}/releases/download/v${NEWER_VERSION}/latest-mac.yml`,
            `/assets/v${NEWER_VERSION}/Forge-IDE-${NEWER_VERSION}-mac-${ARCH}.zip`
        ]));

        const exited = new Promise<void>(resolve => launched!.app.process().once('exit', () => resolve()));
        await ready.locator('button[data-action="Restart to Update"]').click();
        await exited;
        await expect.poll(() => plistVersion(fixture.target), { timeout: 30_000 }).toBe(NEWER_VERSION);
        await expect.poll(() => fs.existsSync(fixture.marker) ? fs.readFileSync(fixture.marker, 'utf8') : '', { timeout: 30_000 })
            .toContain(`launched ${NEWER_VERSION}`);
        await expect.poll(() => fs.existsSync(path.join(fixture.root, 'Applications', '.Forge IDE.update')), { timeout: 10_000 }).toBe(false);
        expect(fs.readdirSync(path.join(fixture.root, 'Applications'))).toEqual(['Forge IDE.app']);
    });
});
