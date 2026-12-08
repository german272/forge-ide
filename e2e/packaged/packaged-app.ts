import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { _electron, ElectronApplication, expect, Page } from '@playwright/test';
import { FIRST_RUN_MARKER_FILE } from '@forge/core';
import { LaunchedApp, REPO_ROOT, waitForFrontendPage } from '@forge/perf';

/**
 * Helpers of the packaged-app e2e tests (`yarn e2e:packaged`, needs `yarn build && yarn package:mac --dir`).
 * Same isolation as @forge/perf's launchForge (throwaway THEIA_CONFIG_DIR, FORGE_HOME and --electronUserData,
 * invisible window), but the app is the signed `Forge IDE.app` from dist/ and THEIA_DEFAULT_PLUGINS is left
 * unset, so @forge/installer has to find the bundled plugins itself.
 */

export const DIST_DIR = path.join(REPO_ROOT, 'dist');
export const PRODUCT_NAME = 'Forge IDE';

/** electron-builder's unpacked output: dist/mac-arm64/Forge IDE.app, dist/mac/Forge IDE.app for x64. */
export function packagedAppPath(arch: string = process.arch, dist: string = DIST_DIR): string {
    return path.join(dist, arch === 'x64' ? 'mac' : `mac-${arch}`, `${PRODUCT_NAME}.app`);
}

export function executableOf(appBundle: string): string {
    return path.join(appBundle, 'Contents', 'MacOS', PRODUCT_NAME);
}

export function resourcesOf(appBundle: string): string {
    return path.join(appBundle, 'Contents', 'Resources');
}

/** A value of the bundle's Info.plist. */
export function infoPlist(appBundle: string, key: string): string {
    return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(appBundle, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
}

export function requirePackagedApp(appBundle: string = packagedAppPath()): string {
    if (!fs.existsSync(executableOf(appBundle))) {
        throw new Error(`${appBundle} not found: run "yarn build && yarn package:mac --dir" first`);
    }
    return appBundle;
}

/** Runs scripts/package-mac.mjs (the caller holds the app lock: yarn e2e:packaged runs under scripts/app-lock.sh). */
export function packageApp(args: readonly string[]): void {
    execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'package-mac.mjs'), ...args], { cwd: REPO_ROOT, stdio: 'inherit' });
}

export interface PackagedLaunchOptions {
    readonly appBundle: string;
    readonly workspace?: string;
    /** Reuse this profile folder and keep it after killForge (a relaunch, the update test). */
    readonly profileDir?: string;
    readonly settings?: Readonly<Record<string, unknown>>;
    readonly env?: Readonly<Record<string, string>>;
}

export interface PackagedApp extends LaunchedApp {
    /** Environment the app was started with (for a second instance / the `forge` launcher). */
    readonly env: Readonly<Record<string, string>>;
    readonly userDataDir: string;
}

const SETTINGS = {
    'files.autoSave': 'off',
    'security.workspace.trust.enabled': false,
    'workbench.startupEditor': 'none',
    'extensions.autoUpdate': false,
    'forge.git.autoFetchMinutes': 0
};

/** Profile folders: config (THEIA_CONFIG_DIR), forge-home (FORGE_HOME), user-data (--electronUserData). */
export function profileEnv(profileDir: string, settings: Readonly<Record<string, unknown>> = {}): Record<string, string> {
    const configDir = path.join(profileDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    const settingsFile = path.join(configDir, 'settings.json');
    if (!fs.existsSync(settingsFile)) {
        fs.writeFileSync(settingsFile, JSON.stringify({ ...SETTINGS, ...settings }, undefined, 2));
    }
    const forgeHome = path.join(profileDir, 'forge-home');
    fs.mkdirSync(forgeHome, { recursive: true });
    const marker = path.join(forgeHome, FIRST_RUN_MARKER_FILE);
    if (!fs.existsSync(marker)) {
        fs.writeFileSync(marker, JSON.stringify({ keymap: 'webstorm', theme: 'forge-dark', completedAt: 0 }));
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) {
            env[key] = value;
        }
    }
    // The packaged app must find its bundled plugins on its own (@forge/installer).
    delete env.THEIA_DEFAULT_PLUGINS;
    delete env.ELECTRON_RUN_AS_NODE;
    env.THEIA_CONFIG_DIR = configDir;
    env.FORGE_HOME = forgeHome;
    return env;
}

export async function launchPackaged(options: PackagedLaunchOptions): Promise<PackagedApp> {
    const appBundle = requirePackagedApp(options.appBundle);
    const ownsTempDir = options.profileDir === undefined;
    const tempDir = options.profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-packaged-'));
    const env = { ...profileEnv(tempDir, options.settings), ...options.env };
    const userDataDir = path.join(tempDir, 'user-data');
    const launchStartedAt = Date.now();
    // A bundled app has no script path in argv: Theia reads the arguments right after the executable, so
    // Playwright's leading `--inspect=0 --remote-debugging-port=0` are just flags here (no `--forge-bench` needed).
    const app = await _electron.launch({
        executablePath: executableOf(appBundle),
        args: [`--electronUserData=${userDataDir}`, ...(options.workspace ? [options.workspace] : [])],
        cwd: os.homedir(),
        env,
        timeout: 180_000
    });
    if (process.env.FORGE_SHOW_WINDOW !== '1') {
        await hideFromUser(app);
    }
    const window = await waitForFrontendPage(app, () => true, 180_000);
    return { app, window, launchStartedAt, tempDir, ownsTempDir, env, userDataDir };
}

/** Same as @forge/perf's (not exported there): no Dock icon, transparent click-through windows, never focused. */
export async function hideFromUser(app: ElectronApplication): Promise<void> {
    await app.evaluate(({ app: electronApp, BrowserWindow }) => {
        electronApp.dock?.hide();
        electronApp.focus = () => undefined;
        const tame = (win: Electron.BrowserWindow): void => {
            win.setOpacity(0);
            win.setIgnoreMouseEvents(true);
            win.setSkipTaskbar(true);
            win.webContents.setBackgroundThrottling(false);
            const showInactive = win.showInactive.bind(win);
            win.show = () => showInactive();
            win.focus = () => undefined;
            win.moveTop = () => undefined;
        };
        BrowserWindow.getAllWindows().forEach(tame);
        electronApp.on('browser-window-created', (_event, win) => tame(win));
    });
}

/** Runs `Contents/Resources/bin/forge <args>` like a terminal would; resolves with its exit code. */
export function runCliLauncher(appBundle: string, args: readonly string[], env: Readonly<Record<string, string>>, timeout = 30_000): Promise<number | null> {
    const child = spawn(path.join(resourcesOf(appBundle), 'bin', 'forge'), [...args], { env, stdio: 'ignore', cwd: os.homedir() });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('bin/forge did not exit'));
        }, timeout);
        child.on('exit', code => {
            clearTimeout(timer);
            resolve(code);
        });
    });
}

/** Runs a palette command with bounded waits (retry it with expect(...).toPass while plugins are loading). */
export async function tryCommand(page: Page, label: string, timeout: number): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    if (!await palette.isVisible()) {
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 2_000 });
    }
    await palette.locator('input').first().fill(`>${label}`);
    const row = page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first();
    try {
        await row.waitFor({ timeout });
    } catch (error) {
        await page.keyboard.press('Escape');
        throw error;
    }
    await row.click();
    await expect(palette).toBeHidden({ timeout: 5_000 });
}

/** Quick open (Cmd+P): Theia's file search runs the bundled ripgrep (`rg --files`). */
export async function openFile(page: Page, name: string, timeout = 60_000): Promise<void> {
    await page.keyboard.press('Meta+P');
    await page.keyboard.type(name, { delay: 20 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: name }).first().waitFor({ timeout });
    await page.keyboard.press('Enter');
    await page.locator('.monaco-editor.focused').first().waitFor({ timeout });
}

/** A git repository with a TypeScript file that has a type error (diagnostics prove the TS plugin works). */
export function createWorkspace(prefix: string): string {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `forge-e2e-${prefix}-`)));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: prefix, private: true, version: '1.0.0' }, undefined, 2));
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'ES2022' } }, undefined, 2));
    fs.writeFileSync(path.join(root, 'broken.ts'), 'export const answer: number = "forty-two";\n');
    const git = (...args: string[]): void => {
        execFileSync('git', args, {
            cwd: root, stdio: 'ignore',
            env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Forge E2E', GIT_AUTHOR_EMAIL: 'e2e@forge.invalid',
                GIT_COMMITTER_NAME: 'Forge E2E', GIT_COMMITTER_EMAIL: 'e2e@forge.invalid' }
        });
    };
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'fixture');
    return root;
}
