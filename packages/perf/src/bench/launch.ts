import { _electron, ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { FIRST_RUN_MARKER_FILE, ForgeMark, ForgeMarkName } from '@forge/core';
import { parseFootprintSummaryMb } from './footprint.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireFromHere = createRequire(import.meta.url);

/** packages/perf/lib/bench → repository root */
export const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');
export const APP_DIR = path.join(REPO_ROOT, 'applications', 'electron');
export const PLUGINS_DIR = path.join(REPO_ROOT, 'plugins');

export interface LaunchOptions {
    /** Folder opened as the workspace (stage 4: a project tab). Omitted: the stored session is restored. */
    readonly workspace?: string;
    /** Load the built-in VS Code extensions from plugins/. */
    readonly plugins: boolean;
    /** Load the VS Code extensions from this folder instead (e2e fixtures); overrides `plugins`. */
    readonly pluginsDir?: string;
    /** Extra user settings written to the throwaway config dir. */
    readonly settings?: Readonly<Record<string, unknown>>;
    /**
     * Reuse this folder as the profile (config + user data) and keep it after killForge,
     * to test state that survives a restart. Default: a fresh temp folder, deleted on kill.
     */
    readonly profileDir?: string;
    /** Extra environment variables for the app (e.g. GIT_CONFIG_NOSYSTEM for git e2e tests). */
    readonly env?: Readonly<Record<string, string>>;
    /**
     * Stage 7: show the first-run dialog (keymap / theme). Default false: the launcher writes the first-run
     * marker into FORGE_HOME so the dialog never blocks tests and benchmarks.
     */
    readonly firstRun?: boolean;
}

export interface LaunchedApp {
    readonly app: ElectronApplication;
    readonly window: Page;
    /** Epoch ms right before Electron was spawned. */
    readonly launchStartedAt: number;
    readonly tempDir: string;
    /** False when the caller passed profileDir: killForge leaves the folder alone. */
    readonly ownsTempDir: boolean;
}

/** Settings that keep benchmarks deterministic and never write to the workspace. */
const BENCH_SETTINGS = {
    'files.autoSave': 'off',
    // The "Do you trust this folder?" modal blocks all input in a fresh profile.
    'security.workspace.trust.enabled': false,
    'workbench.startupEditor': 'none',
    'extensions.autoUpdate': false,
    // Stage 5: no background `git fetch` of the benchmark workspace (network, CPU) during measurements.
    'forge.git.autoFetchMinutes': 0
};

let lastLaunchEnv: Record<string, string> = {};

/** Our args start after this marker; the loader drops everything before it from argv. */
const LOADER_MARK = '--forge-bench';

/**
 * With `executablePath`, Playwright does not inject its Electron loader, so the app became ready and opened
 * its windows while Playwright was still connecting; about one launch in ten then attached to a page in the
 * middle of a navigation and `electron.launch` hung until its timeout (and left the app running). This
 * loader requires Playwright's own (it holds `ready` until Playwright says go) and then gives Theia the argv
 * of a plain `electron <main> …args` start.
 */
function writeLaunchLoader(tempDir: string): string {
    const playwrightLoader = path.join(path.dirname(requireFromHere.resolve('playwright-core/package.json')), 'lib', 'server', 'electron', 'loader.js');
    const file = path.join(tempDir, 'forge-launch-loader.cjs');
    fs.writeFileSync(file, [
        `require(${JSON.stringify(playwrightLoader)});`,
        `const mark = process.argv.indexOf(${JSON.stringify(LOADER_MARK)});`,
        'if (mark > 0) {',
        '    process.argv.splice(1, mark);',
        '}',
        ''
    ].join('\n'));
    return file;
}

/**
 * Starts a second app process with the same profile, like `forge <path>` from a terminal: Theia's
 * single-instance lock hands the path to the running app (stage 4: it opens as a tab) and the second
 * process exits. Resolves with its exit code.
 */
export async function launchSecondInstance(launched: LaunchedApp, folder: string, timeout = 30_000): Promise<number | null> {
    const { spawn } = await import('child_process');
    const main = path.join(APP_DIR, 'lib', 'backend', 'electron-main.js');
    const electronPath = String(requireFromHere('electron'));
    // No Playwright flags in front here: Theia drops `electron <main>` from argv, so the folder is the `[file]` positional.
    const child = spawn(electronPath, [main, `--electronUserData=${path.join(launched.tempDir, 'user-data')}`, folder],
        { cwd: APP_DIR, env: lastLaunchEnv, stdio: 'ignore' });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('The second instance did not exit'));
        }, timeout);
        child.on('exit', code => {
            clearTimeout(timer);
            resolve(code);
        });
    });
}

export async function launchForge(options: LaunchOptions): Promise<LaunchedApp> {
    const main = path.join(APP_DIR, 'lib', 'backend', 'electron-main.js');
    if (!fs.existsSync(main)) {
        throw new Error(`${main} not found: run "yarn build" first`);
    }
    const ownsTempDir = options.profileDir === undefined;
    const tempDir = options.profileDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'forge-bench-'));
    const configDir = path.join(tempDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'settings.json'), JSON.stringify({ ...BENCH_SETTINGS, ...options.settings }, undefined, 2));

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) {
            env[key] = value;
        }
    }
    env.THEIA_CONFIG_DIR = configDir;
    // Stage 4: session.json and per-project state live in FORGE_HOME (~/.forge by default).
    env.FORGE_HOME = path.join(tempDir, 'forge-home');
    Object.assign(env, options.env);
    const markerFile = path.join(env.FORGE_HOME, FIRST_RUN_MARKER_FILE);
    if (!options.firstRun && !fs.existsSync(markerFile)) {
        fs.mkdirSync(env.FORGE_HOME, { recursive: true });
        fs.writeFileSync(markerFile, JSON.stringify({ keymap: 'webstorm', theme: 'forge-dark', completedAt: 0 }));
    }
    env.THEIA_DEFAULT_PLUGINS = options.pluginsDir ? `local-dir:${options.pluginsDir}` : options.plugins ? `local-dir:${PLUGINS_DIR}` : '';

    const electronPath = String(requireFromHere('electron'));
    lastLaunchEnv = env;
    const launchStartedAt = Date.now();
    const app = await _electron.launch({
        executablePath: electronPath,
        // The loader holds Electron's `ready` until Playwright has connected (see writeLaunchLoader) and
        // leaves argv as `electron <main> …args`, so the workspace is Theia's `[file]` positional.
        args: ['-r', writeLaunchLoader(tempDir), LOADER_MARK, main, `--electronUserData=${path.join(tempDir, 'user-data')}`,
            ...(options.workspace ? [options.workspace] : [])],
        cwd: APP_DIR,
        env,
        timeout: 180_000
    });
    const background = process.env.FORGE_SHOW_WINDOW !== '1';
    if (background) {
        await hideFromUser(app);
    }
    // Stage 4: the BrowserWindow hosts one WebContentsView per project; the first page Playwright sees may be
    // the host page, so wait for a Theia frontend page.
    const window = await waitForFrontendPage(app, () => true, 180_000);
    return { app, window, launchStartedAt, tempDir, ownsTempDir };
}

/** URL of a Theia frontend page (a project view), as opposed to the host window's own page. */
export function isFrontendUrl(url: string): boolean {
    return url.includes('/lib/frontend/index.html');
}

/** Project id of a frontend page (`?forgeProject=<id>`), undefined for a stand-alone Theia window. */
export function projectIdOfPage(page: Page): string | undefined {
    try {
        return new URL(page.url()).searchParams.get('forgeProject') ?? undefined;
    } catch {
        return undefined;
    }
}

const focusEmulated = new WeakSet<Page>();

/**
 * Waits for a frontend page matching `predicate` (e.g. a project's view). In the invisible mode the window
 * never gets OS focus, so DOM focus events are emulated on every page returned.
 */
export async function waitForFrontendPage(app: ElectronApplication, predicate: (page: Page) => boolean, timeout = 60_000): Promise<Page> {
    const deadline = Date.now() + timeout;
    for (;;) {
        const page = app.windows().find(p => !p.isClosed() && isFrontendUrl(p.url()) && predicate(p));
        if (page) {
            if (process.env.FORGE_SHOW_WINDOW !== '1' && !focusEmulated.has(page)) {
                focusEmulated.add(page);
                const cdp = await page.context().newCDPSession(page);
                await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
            }
            return page;
        }
        if (Date.now() > deadline) {
            throw new Error('No Theia frontend page appeared');
        }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

/** The page of a project's view (stage 4). */
export function projectPage(app: ElectronApplication, projectId: string, timeout = 60_000): Promise<Page> {
    return waitForFrontendPage(app, page => projectIdOfPage(page) === projectId, timeout);
}

/**
 * Runs the app invisibly so e2e tests and benchmarks don't pop up over whatever the user is doing:
 * no Dock icon, windows fully transparent, click-through, never focused or raised.
 * Rendering keeps running (background throttling off), so timings stay meaningful.
 * Set FORGE_SHOW_WINDOW=1 to watch a run.
 */
async function hideFromUser(app: ElectronApplication): Promise<void> {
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

/** Waits until the renderer has recorded `mark` and returns its epoch time. */
export async function waitForMark(window: Page, mark: ForgeMarkName, timeout = 180_000): Promise<number> {
    const handle = await window.waitForFunction(name => {
        const entry = performance.getEntriesByName(name, 'mark')[0];
        return entry ? performance.timeOrigin + entry.startTime : undefined;
    }, mark, { timeout, polling: 25 });
    return Number(await handle.jsonValue());
}

export async function waitForInteractive(window: Page): Promise<number> {
    const [layout, workspace] = await Promise.all([
        waitForMark(window, ForgeMark.LayoutReady),
        waitForMark(window, ForgeMark.WorkspaceReady)
    ]);
    return Math.max(layout, workspace);
}

interface ProcessRow {
    readonly pid: number;
    readonly ppid: number;
    readonly rssKb: number;
    readonly command: string;
}

function listProcesses(): ProcessRow[] {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' });
    return out.split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter((m): m is RegExpMatchArray => !!m)
        .map(m => ({ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), command: m[4] }));
}

function descendants(rootPid: number, rows: readonly ProcessRow[]): ProcessRow[] {
    const result: ProcessRow[] = [];
    const queue = [rootPid];
    while (queue.length > 0) {
        const pid = queue.shift()!;
        const self = rows.find(r => r.pid === pid);
        if (self) {
            result.push(self);
        }
        rows.filter(r => r.ppid === pid).forEach(child => queue.push(child.pid));
    }
    return result;
}

export interface MemorySample {
    /** Sum of RSS over the Electron process and all its descendants (backend, plugin hosts, ripgrep...). */
    readonly processTreeRssMb: number;
    /** Sum of Electron's own working set over its Chromium processes. */
    readonly electronWorkingSetMb: number;
    /**
     * macOS only: `footprint` summary over the tree (dirty + compressed memory owned by the
     * processes, shared pages counted once). This is what Activity Monitor shows as "Memory".
     */
    readonly footprintMb?: number;
    readonly processes: number;
}

function sampleFootprintMb(pids: readonly number[]): number | undefined {
    try {
        const output = execFileSync('footprint', pids.flatMap(pid => ['-p', String(pid)]),
            { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
        return parseFootprintSummaryMb(output);
    } catch {
        return undefined;
    }
}

export async function sampleMemory(app: ElectronApplication): Promise<MemorySample> {
    const electronKb = await app.evaluate(({ app: electronApp }) =>
        electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.memory.workingSetSize, 0));
    const rootPid = app.process().pid;
    if (process.platform === 'win32' || rootPid === undefined) {
        return { processTreeRssMb: electronKb / 1024, electronWorkingSetMb: electronKb / 1024, processes: 0 };
    }
    const tree = descendants(rootPid, listProcesses());
    const rssKb = tree.reduce((sum, row) => sum + row.rssKb, 0);
    const footprintMb = process.platform === 'darwin' ? sampleFootprintMb(tree.map(row => row.pid)) : undefined;
    return { processTreeRssMb: rssKb / 1024, electronWorkingSetMb: electronKb / 1024, footprintMb, processes: tree.length };
}

/**
 * Ends the app without saving anything: dirty editors from typing benchmarks
 * would otherwise block a graceful close with a save prompt.
 */
export async function killForge(launched: LaunchedApp): Promise<void> {
    let rootPid: number | undefined;
    try {
        rootPid = launched.app.process().pid;
    } catch {
        // The app was already closed (e.g. a graceful quit in a test): nothing left to kill.
    }
    if (rootPid !== undefined) {
        if (process.platform === 'win32') {
            try { execFileSync('taskkill', ['/T', '/F', '/PID', String(rootPid)]); } catch { /* already gone */ }
        } else {
            const pids = descendants(rootPid, listProcesses()).map(row => row.pid).reverse();
            for (const pid of pids) {
                try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
            }
        }
    }
    if (launched.ownsTempDir) {
        fs.rmSync(launched.tempDir, { recursive: true, force: true });
    }
}
