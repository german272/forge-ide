import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, projectsSnapshot, waitForInteractive } from '@forge/perf';
import {
    createWorkspace, infoPlist, launchPackaged, openFile, packagedAppPath, requirePackagedApp, resourcesOf, runCliLauncher, tryCommand
} from './packaged-app.js';

/**
 * Stage 7, «Инсталляторы»: the packaged app (dist/mac-<arch>/Forge IDE.app from `yarn package:mac --dir`) is
 * signed (ad-hoc, hardened runtime), self-contained (no node_modules) and works on its own: it becomes
 * interactive, loads the bundled VS Code plugins (TypeScript diagnostics in an editor), runs ripgrep (quick open),
 * opens a terminal (node-pty), serves the vscode.git facade, and `Contents/Resources/bin/forge <path>` hands a
 * folder over to the running instance.
 */

/** FORGE_PACKAGED_ARCH=x64 tests dist/mac/Forge IDE.app (under Rosetta on Apple silicon). */
const PACKAGED_ARCH = process.env.FORGE_PACKAGED_ARCH || process.arch;
/** Rosetta translates the whole x64 app on its first launch and runs it slower afterwards. */
const SLOW = PACKAGED_ARCH !== process.arch ? 4 : 1;
const STRIP_ITEM = '#forge-terminal-strip .forge-terminal-strip-item';
const PANEL = '#forge-terminal-panel';

interface TerminalHook {
    bufferText(sessionId: string): string;
    tabs(): readonly { readonly activeSessionId: string }[];
    send(sessionId: string, text: string): Promise<void>;
}
type HookWindow = Window & { __forgeTerminalTest?: TerminalHook };

async function terminalText(page: Page, sessionId: string): Promise<string> {
    return page.evaluate(id => (window as HookWindow).__forgeTerminalTest?.bufferText(id) ?? '', sessionId);
}

test('packaged app: signature, bundle layout, plugins, ripgrep, terminal, git facade, forge CLI', async () => {
    test.setTimeout(420_000 * SLOW);
    const appBundle = requirePackagedApp(packagedAppPath(PACKAGED_ARCH));
    const resources = resourcesOf(appBundle);

    // 1. Signed (ad-hoc unless built with CSC_NAME) with the hardened runtime; the expected Info.plist.
    execFileSync('codesign', ['--verify', '--deep', '--strict', appBundle]);
    // codesign -d prints to stderr.
    const signature = execFileSync('sh', ['-c', 'codesign -dv "$1" 2>&1', 'sh', appBundle], { encoding: 'utf8' });
    expect(signature).toMatch(/flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/);
    expect(infoPlist(appBundle, 'CFBundleIdentifier')).toBe('dev.forge.ide');
    expect(infoPlist(appBundle, 'CFBundleName')).toBe('Forge IDE');
    expect(infoPlist(appBundle, 'LSApplicationCategoryType')).toBe('public.app-category.developer-tools');

    // 2. Layout: bundles without node_modules or source maps, the built-in plugins and the CLI launcher.
    const appDir = path.join(resources, 'app');
    expect(fs.existsSync(path.join(appDir, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(appDir, 'lib', 'backend', 'main.js'))).toBe(true);
    expect(fs.readdirSync(path.join(appDir, 'lib', 'frontend')).filter(file => file.endsWith('.map'))).toEqual([]);
    expect(fs.readdirSync(path.join(appDir, 'lib', 'prebuilds'))).toEqual([`darwin-${PACKAGED_ARCH}`]);
    // Downloaded plugins are unpacked .vsix files (manifest in extension/), the facade is a plain folder.
    for (const manifest of ['vscode.typescript-language-features/extension', 'eamodio.gitlens/extension', 'vscode.git']) {
        expect(fs.existsSync(path.join(resources, 'plugins', manifest, 'package.json')), manifest).toBe(true);
    }
    expect(fs.statSync(path.join(resources, 'bin', 'forge')).mode & 0o111).not.toBe(0);

    const workspace = createWorkspace('packaged');
    const second = createWorkspace('packaged-cli');
    const launched = await launchPackaged({ appBundle, workspace });
    try {
        const { app, window } = launched;
        await waitForInteractive(window);

        // 3. @forge/installer: packaged, the bundled plugins folder, a locale for child processes.
        const main = await app.evaluate(({ app: electronApp }) => ({
            isPackaged: electronApp.isPackaged,
            resourcesPath: process.resourcesPath,
            plugins: process.env.THEIA_DEFAULT_PLUGINS,
            lang: process.env.LANG
        }));
        expect(main.isPackaged).toBe(true);
        expect(fs.realpathSync(main.resourcesPath)).toBe(fs.realpathSync(resources));
        expect(main.plugins).toBe(`local-dir:${path.join(main.resourcesPath, 'plugins')}`);
        expect(main.lang).toBeTruthy();

        // 4. Quick open lists files through the bundled ripgrep; the TypeScript plugin reports the type error.
        await openFile(window, 'broken.ts', 60_000 * SLOW);
        await expect(window.locator('.monaco-editor .squiggly-error').first()).toBeAttached({ timeout: 180_000 * SLOW });

        // 5. A terminal (node-pty + spawn-helper from lib/prebuilds) runs a command.
        await window.locator(STRIP_ITEM).first().click({ timeout: 60_000 * SLOW });
        await expect(window.locator(PANEL)).toBeVisible();
        const sessionId = await window.evaluate(() => (window as HookWindow).__forgeTerminalTest?.tabs()[0]?.activeSessionId ?? '');
        expect(sessionId).not.toBe('');
        await expect.poll(async () => (await terminalText(window, sessionId)).trim().length, { timeout: 30_000 * SLOW }).toBeGreaterThan(0);
        await window.evaluate(id => (window as HookWindow).__forgeTerminalTest?.send(id, 'echo packaged-$((40 + 2))\r'), sessionId);
        await expect.poll(() => terminalText(window, sessionId), { timeout: 30_000 * SLOW }).toContain('packaged-42');

        // 6. The vscode.git facade (a bundled plugin) serves the project's repository.
        const facadeMessage = window.locator('.theia-notification-message', { hasText: /Git Facade: 1 repository/ });
        await expect(async () => {
            await tryCommand(window, 'Git Facade: Show Repositories', 5_000);
            await expect(facadeMessage.first()).toBeVisible({ timeout: 3_000 });
        }).toPass({ timeout: 180_000 * SLOW, intervals: [2_000] });

        // 7. `forge <path>` from a terminal: the launcher starts a second process that hands the folder to this
        //    instance (single-instance lock of the same user data folder) and exits; the folder opens as a tab.
        const exitCode = await runCliLauncher(appBundle, [`--electronUserData=${launched.userDataDir}`, second], launched.env);
        expect(exitCode).toBe(0);
        await expect.poll(async () => {
            const snapshot = await projectsSnapshot(app);
            return snapshot.projects.some(project => project.root === second);
        }, { timeout: 60_000 * SLOW }).toBe(true);
        expect(app.windows().filter(page => !page.isClosed()).length).toBeGreaterThan(0);
    } finally {
        await killForge(launched);
        fs.rmSync(workspace, { recursive: true, force: true });
        fs.rmSync(second, { recursive: true, force: true });
    }
});
