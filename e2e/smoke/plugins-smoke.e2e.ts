import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { ForgePluginCommands } from '@forge/core';
import { killForge, launchForge, LaunchedApp, PLUGINS_DIR, REPO_ROOT, waitForInteractive } from '@forge/perf';
import type { PluginActivationRecord, PluginProfilerSnapshot } from '@forge/plugins/lib/common/profiler-protocol';
import { CachedVsix, ensureSmokeVsixes, macTargetPlatform } from './openvsx-download.js';
import { fixtureFilesToOpen, modelId, SMOKE_PLUGINS, toolchainCommands } from './smoke-plugins.js';
import { DRIVER_PLUGINS_DIR, SmokeDriver, waitForDriver } from './smoke-driver.js';

/**
 * Stage 7 acceptance «Smoke-тест 20 плагинов в CI зелёный» (docs/stage7-design.md). Run by `yarn smoke:plugins`
 * (needs network on the first run: ~300 MB into ~/.cache/forge-ide/smoke-plugins; later runs reuse the cache).
 *
 * 1. Resolve the newest compatible .vsix of each plugin (and its dependencies) on Open VSX, download into the cache.
 * 2. Launch Forge with the built-in plugins on a copy of e2e/smoke/fixture (a git repository), plus the test-only
 *    driver extension that executes commands with arguments inside the plugin host.
 * 3. `forge.plugins.installVsix <path>` for every .vsix, open the fixture files, `forge.plugins.activate <id>`.
 * 4. Green = in `forge.plugins.profilerSnapshot` all 20 are `activated` without an error and the plugin host
 *    never restarted. The table goes to the console and to test-results/plugins-smoke.json.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(here, 'fixture');
const RESULT_FILE = path.join(REPO_ROOT, 'test-results', 'plugins-smoke.json');
/** stdout / stderr of the app (backend and plugin host logs): the details behind a failed activation. */
const LOG_FILE = path.join(REPO_ROOT, 'test-results', 'plugins-smoke.log');

/** Theia's VS Code API version (VSCODE_DEFAULT_API_VERSION): plugins requiring a newer one are not picked. */
function theiaApiVersion(): string {
    if (process.env.FORGE_SMOKE_API_VERSION) {
        return process.env.FORGE_SMOKE_API_VERSION;
    }
    const requireFromRepo = createRequire(path.join(REPO_ROOT, 'package.json'));
    const api = requireFromRepo('@theia/application-package/lib/api') as { DEFAULT_SUPPORTED_API_VERSION: string };
    return api.DEFAULT_SUPPORTED_API_VERSION;
}

/** Settings that keep plugins from nagging (telemetry, welcome pages, update prompts) during the run. */
const SMOKE_SETTINGS: Readonly<Record<string, unknown>> = {
    'telemetry.telemetryLevel': 'off',
    'redhat.telemetry.enabled': false,
    'extensions.ignoreRecommendations': true,
    'workbench.iconTheme': 'material-icon-theme',
    'go.toolsManagement.autoUpdate': false,
    'go.toolsManagement.checkForUpdates': 'off',
    'go.survey.prompt': false,
    'go.showWelcome': false,
    'gitlens.showWelcomeOnInstall': false,
    'gitlens.showWhatsNewAfterUpgrades': false,
    'intelephense.telemetry.enabled': false,
    'rust-analyzer.checkOnSave': false,
    'rust-analyzer.cargo.autoreload': false,
    'lldb.suppressUpdateNotifications': true,
    'python.experiments.enabled': false,
    'basedpyright.disableLanguageServices': false,
    'errorLens.enabled': true
};

interface Prompt {
    readonly kind: 'notification' | 'dialog';
    readonly text: string;
}

interface SmokeRow {
    readonly id: string;
    readonly name: string;
    readonly source: 'vsix' | 'built-in';
    /** No main module: nothing to activate (the profiler reports it activated without timings). */
    readonly declarative?: boolean;
    readonly version?: string;
    readonly targetPlatform?: string;
    readonly installMs?: number;
    readonly installError?: string;
    readonly activateCommandMs?: number;
    readonly activateCommandError?: string;
    readonly state: string;
    readonly loadMs?: number;
    readonly activateMs?: number;
    readonly error?: string;
    /** `isActive` of the plugin as the plugin host itself reports it (vscode.extensions). */
    readonly hostActive?: boolean;
    /** Why a failure is tolerated (a toolchain the plugin's activate() needs is not installed). */
    readonly degraded?: string;
    readonly ok: boolean;
}

function which(command: string): string | undefined {
    try {
        return execFileSync('/bin/sh', ['-lc', `command -v ${command}`], { encoding: 'utf8' }).trim() || undefined;
    } catch {
        return undefined;
    }
}

function copyFixture(): string {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-smoke-ws-'));
    fs.cpSync(FIXTURE_DIR, workspace, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
    try {
        git('init', '-q', '-b', 'main');
        git('add', '-A');
        git('-c', 'user.name=Forge Smoke', '-c', 'user.email=smoke@forge.invalid', 'commit', '-q', '-m', 'Smoke fixture');
    } catch {
        // No git: GitLens still activates, it just has no repository to show.
    }
    return workspace;
}

/** Collects plugin notifications and modal dialogs, then dismisses them so nothing blocks the run. */
async function dismissPrompts(window: Page, seen: Prompt[]): Promise<void> {
    const found = await window.evaluate(() => {
        const prompts: Array<{ kind: 'notification' | 'dialog'; text: string }> = [];
        document.querySelectorAll('.theia-notification-list-item').forEach(item => {
            const message = item.querySelector('.theia-notification-message')?.textContent?.trim() ?? '';
            const source = item.querySelector('.theia-notification-source')?.textContent?.trim() ?? '';
            if (message) {
                prompts.push({ kind: 'notification', text: source ? `${source}: ${message}` : message });
            }
        });
        document.querySelectorAll('.dialogOverlay .dialogBlock').forEach(dialog => {
            const text = (dialog.textContent ?? '').replace(/\s+/g, ' ').trim();
            if (text) {
                prompts.push({ kind: 'dialog', text });
            }
        });
        return prompts;
    }).catch(() => [] as Prompt[]);
    for (const prompt of found) {
        if (!seen.some(known => known.kind === prompt.kind && known.text === prompt.text)) {
            seen.push(prompt);
        }
    }
    if (found.some(prompt => prompt.kind === 'dialog') || await window.locator('.quick-input-widget').isVisible().catch(() => false)) {
        await window.keyboard.press('Escape').catch(() => undefined);
    }
}

function formatTable(rows: readonly SmokeRow[]): string {
    const header = ['', 'plugin', 'source', 'version', 'state', 'activate ms', 'load ms', 'error'];
    const lines = rows.map(row => [
        !row.ok ? 'FAIL' : row.degraded ? 'DEGR' : 'OK',
        row.id,
        row.source,
        row.version ?? '',
        row.state,
        row.activateMs !== undefined ? row.activateMs.toFixed(0) : '',
        row.loadMs !== undefined ? row.loadMs.toFixed(0) : '',
        (row.degraded ?? row.installError ?? (row.state.startsWith('activated') ? '' : row.activateCommandError ?? row.error) ?? '').split('\n')[0].slice(0, 80)
    ]);
    const widths = header.map((title, column) => Math.max(title.length, ...lines.map(line => line[column].length)));
    const render = (cells: readonly string[]) => cells.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd();
    return [render(header), render(widths.map(width => '-'.repeat(width))), ...lines.map(render)].join('\n');
}

type HookWindow = Window & { __forgePluginsTest?: { executeCommand(id: string, ...args: unknown[]): Promise<unknown> } };

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no result after ${ms} ms`)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Runs a frontend command with arguments: through the Plugins window's test hook
 * (`window.__forgePluginsTest.executeCommand`, survives a plugin host crash) when it exists, else through the
 * driver extension in the plugin host.
 */
async function executeCommand<T>(page: Page, driver: SmokeDriver, id: string, args: readonly unknown[] = [], timeoutMs = 120_000): Promise<T> {
    const hasHook = await page.evaluate(() => typeof (window as HookWindow).__forgePluginsTest?.executeCommand === 'function').catch(() => false);
    if (!hasHook) {
        return driver.command<T>(id, args, timeoutMs);
    }
    return withTimeout(page.evaluate(([command, commandArgs]) =>
        (window as HookWindow).__forgePluginsTest!.executeCommand(command, ...commandArgs), [id, [...args]] as const) as Promise<T>, timeoutMs, id);
}

interface InstallResult {
    readonly status?: string;
    readonly loaded?: boolean;
    readonly notLoadedReason?: string;
}

test('smoke: the 20 plugins of the spec install and activate', async () => {
    test.setTimeout(60 * 60_000);
    const apiVersion = theiaApiVersion();
    const targetPlatform = macTargetPlatform();
    const builtIn = new Set(fs.readdirSync(PLUGINS_DIR).filter(name => !name.startsWith('.')).map(name => name.toLowerCase()));
    const fromVsix = SMOKE_PLUGINS.filter(plugin => !builtIn.has(modelId(plugin.id)));

    // 1. Download (or reuse) the .vsix files.
    const downloads = await ensureSmokeVsixes({ ids: fromVsix.map(plugin => plugin.id), apiVersion, targetPlatform, builtIn });
    console.log(`smoke: ${downloads.installOrder.length} .vsix (${(downloads.installOrder.reduce((sum, v) => sum + v.sizeBytes, 0) / 1e6).toFixed(0)} MB, `
        + `${(downloads.downloadedBytes / 1e6).toFixed(0)} MB downloaded now), VS Code API ${apiVersion}, ${targetPlatform}`);

    const workspace = copyFixture();
    const driverDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-smoke-driver-'));
    const token = randomBytes(16).toString('hex');
    const prompts: Prompt[] = [];
    const rows: SmokeRow[] = [];
    let launched: LaunchedApp | undefined;
    let dismisser: ReturnType<typeof setInterval> | undefined;
    let hostCrashed = false;
    let snapshot: PluginProfilerSnapshot | undefined;
    try {
        launched = await launchForge({
            workspace,
            plugins: true,
            settings: SMOKE_SETTINGS,
            env: {
                THEIA_PLUGINS: `local-dir:${DRIVER_PLUGINS_DIR}`,
                FORGE_SMOKE_DRIVER_DIR: driverDir,
                FORGE_SMOKE_DRIVER_TOKEN: token
            }
        });
        const window = launched.window;
        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
        const log = fs.createWriteStream(LOG_FILE);
        launched.app.process().stdout?.on('data', (chunk: Buffer) => log.write(chunk));
        launched.app.process().stderr?.on('data', (chunk: Buffer) => log.write(chunk));
        await waitForInteractive(window);
        const driver: SmokeDriver = await waitForDriver(driverDir, token);
        let busy = false;
        dismisser = setInterval(() => {
            if (!busy) {
                busy = true;
                dismissPrompts(window, prompts).finally(() => { busy = false; });
            }
        }, 1_000);

        // The Forge commands this test drives (packages/plugins, stage 7).
        const required = [ForgePluginCommands.INSTALL_VSIX, ForgePluginCommands.ACTIVATE, ForgePluginCommands.PROFILER_SNAPSHOT];
        await expect.poll(async () => {
            const commands = new Set(await driver.commands());
            return required.filter(id => !commands.has(id));
        }, { timeout: 60_000, message: 'Forge plugin commands are not registered' }).toEqual([]);
        const run = <T>(id: string, args: readonly unknown[] = [], timeoutMs?: number) => executeCommand<T>(window, driver, id, args, timeoutMs);
        const initial = await run<PluginProfilerSnapshot>(ForgePluginCommands.PROFILER_SNAPSHOT);
        const hostPid = initial.hostPid ?? driver.pid;

        // 2. Install: dependencies first, each waits until the plugin host knows the plugin.
        const installed = new Map<string, { ms: number; error?: string }>();
        // Dependencies and pack members first (e.g. ms-python.python before basedpyright, which activates on
        // pyproject.toml right after its install and needs the Python extension's API), then the 20.
        const requested = new Set(SMOKE_PLUGINS.map(plugin => modelId(plugin.id)));
        const installOrder = [
            ...downloads.installOrder.filter(vsix => !requested.has(modelId(vsix.id))),
            ...downloads.installOrder.filter(vsix => requested.has(modelId(vsix.id)))
        ];
        for (const vsix of installOrder) {
            const started = Date.now();
            let error: string | undefined;
            try {
                const result = await run<InstallResult | undefined>(ForgePluginCommands.INSTALL_VSIX, [vsix.file], 600_000);
                if (result && (result.status === 'cancelled' || result.loaded === false)) {
                    throw new Error(`installVsix: ${result.status}${result.notLoadedReason ? ` (${result.notLoadedReason})` : ''}`);
                }
                if (result?.loaded !== true) {
                    // No load report from the command: wait until the plugin host itself lists the plugin.
                    await expect.poll(async () => (await driver.extensions()).some(e => e.id.toLowerCase() === modelId(vsix.id)),
                        { timeout: 120_000, message: `${vsix.id} did not appear in the plugin host` }).toBe(true);
                }
            } catch (e) {
                error = e instanceof Error ? e.message : String(e);
            }
            installed.set(modelId(vsix.id), { ms: Date.now() - started, error });
            console.log(`smoke: installed ${vsix.id} ${vsix.version} in ${Date.now() - started} ms${error ? ` — ${error.split('\n')[0]}` : ''}`);
        }

        // 3. Open the fixture files (language activation), then activate every plugin explicitly.
        for (const file of fixtureFilesToOpen()) {
            await driver.open(path.join(workspace, file)).catch(e => console.log(`smoke: could not open ${file}: ${String(e).split('\n')[0]}`));
        }
        const activation = new Map<string, { ms: number; error?: string; record?: PluginActivationRecord & { declarative?: boolean } }>();
        for (const plugin of SMOKE_PLUGINS) {
            const started = Date.now();
            let error: string | undefined;
            let record: (PluginActivationRecord & { declarative?: boolean }) | undefined;
            try {
                record = await run<PluginActivationRecord & { declarative?: boolean }>(ForgePluginCommands.ACTIVATE, [modelId(plugin.id)], 180_000);
            } catch (e) {
                error = e instanceof Error ? e.message : String(e);
            }
            activation.set(modelId(plugin.id), { ms: Date.now() - started, error, record });
            console.log(`smoke: activate ${plugin.id}: ${record?.state ?? 'error'} in ${Date.now() - started} ms${error ? ` — ${error.split('\n')[0]}` : ''}`);
        }

        // 4. Settle: wait until no plugin is still loading / activating, then read the final snapshot.
        const wanted = new Set(SMOKE_PLUGINS.map(plugin => modelId(plugin.id)));
        const deadline = Date.now() + 120_000;
        for (;;) {
            snapshot = await run<PluginProfilerSnapshot>(ForgePluginCommands.PROFILER_SNAPSHOT);
            const pending = snapshot.plugins.filter(record => wanted.has(record.id.toLowerCase()) && (record.state === 'loaded' || record.state === 'activating'));
            if (pending.length === 0 || Date.now() > deadline) {
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 1_000));
        }
        // Let late prompts (missing toolchains) show up before the verdict.
        await new Promise(resolve => setTimeout(resolve, 5_000));
        await dismissPrompts(window, prompts);
        snapshot = await run<PluginProfilerSnapshot>(ForgePluginCommands.PROFILER_SNAPSHOT);
        hostCrashed = !(await driver.alive()) || (snapshot.hostPid !== undefined && snapshot.hostPid !== hostPid);

        const records = new Map<string, PluginActivationRecord>(snapshot.plugins.map(record => [record.id.toLowerCase(), record]));
        const hostExtensions = hostCrashed ? [] : await driver.extensions().catch(() => []);
        const hostActive = new Map(hostExtensions.map(extension => [extension.id.toLowerCase(), extension.isActive]));
        const strict = process.env.FORGE_SMOKE_STRICT === '1';
        const vsixById = new Map<string, CachedVsix>(downloads.installOrder.map(vsix => [modelId(vsix.id), vsix]));
        for (const plugin of SMOKE_PLUGINS) {
            const id = modelId(plugin.id);
            const activate = activation.get(id);
            // Declarative plugins (no main module: themes, snippets) never show up in the hook's records.
            const record = records.get(id) ?? activate?.record;
            const vsix = vsixById.get(id);
            const install = installed.get(id);
            const activated = record?.state === 'activated' && !record.error && !activate?.error;
            // ES-module plugins are not seen by the profiler hook: then the plugin host's own isActive decides.
            const activeUnprofiled = !record && hostActive.get(id) === true;
            const missingTool = plugin.activationNeeds !== undefined && which(plugin.activationNeeds) === undefined
                ? plugin.activationNeeds : undefined;
            const degraded = !activated && !activeUnprofiled && record?.state === 'failed' && missingTool && !strict
                ? `"${missingTool}" is not installed: the plugin's activate() rejects without it` : undefined;
            const ok = !install?.error && (activated || activeUnprofiled || degraded !== undefined);
            rows.push({
                id: plugin.id,
                name: plugin.name,
                source: vsix ? 'vsix' : 'built-in',
                declarative: activate?.record?.declarative === true,
                version: record?.version ?? vsix?.version,
                targetPlatform: vsix?.targetPlatform,
                installMs: install?.ms,
                installError: install?.error,
                activateCommandMs: activate?.ms,
                activateCommandError: activate?.error,
                state: record?.state ?? (activeUnprofiled ? 'activated (not profiled)' : 'missing'),
                loadMs: record?.loadMs,
                activateMs: record?.activateMs,
                error: record?.error,
                hostActive: hostActive.get(id),
                degraded,
                ok
            });
        }
    } finally {
        if (dismisser) {
            clearInterval(dismisser);
        }
        const toolchains = Object.fromEntries(toolchainCommands().map(command => [command, which(command) ?? null]));
        const green = rows.length === SMOKE_PLUGINS.length && rows.every(row => row.ok) && !hostCrashed;
        const report = {
            date: new Date().toISOString(),
            green,
            apiVersion,
            targetPlatform,
            pluginHost: { crashed: hostCrashed, pid: snapshot?.hostPid, memory: snapshot?.memory },
            toolchains,
            plugins: rows,
            dependencies: downloads.installOrder.filter(vsix => !SMOKE_PLUGINS.some(p => modelId(p.id) === modelId(vsix.id)))
                .map(vsix => ({ id: vsix.id, version: vsix.version, targetPlatform: vsix.targetPlatform })),
            unavailableOnOpenVsx: downloads.unavailable,
            prompts
        };
        fs.mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
        fs.writeFileSync(RESULT_FILE, `${JSON.stringify(report, undefined, 2)}\n`);
        if (rows.length > 0) {
            console.log(`\n${formatTable(rows)}\n`);
        }
        for (const prompt of prompts) {
            console.log(`smoke: ${prompt.kind}: ${prompt.text.slice(0, 200)}`);
        }
        console.log(`smoke: plugin host ${hostCrashed ? 'CRASHED' : 'ok'}; ${prompts.length} prompt(s) dismissed; report: ${path.relative(REPO_ROOT, RESULT_FILE)}, app log: ${path.relative(REPO_ROOT, LOG_FILE)}`);
        if (launched) {
            await killForge(launched);
        }
        fs.rmSync(workspace, { recursive: true, force: true });
        fs.rmSync(driverDir, { recursive: true, force: true });
    }

    expect(hostCrashed, 'the plugin host crashed or restarted').toBe(false);
    expect(rows.filter(row => !row.ok).map(row => `${row.id}: ${row.state} ${row.installError ?? row.activateCommandError ?? row.error ?? ''}`.trim())).toEqual([]);
    expect(rows).toHaveLength(SMOKE_PLUGINS.length);
});
