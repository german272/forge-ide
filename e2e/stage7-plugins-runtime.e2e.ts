import { expect, Page, test } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    killForge, LaunchedApp, launchForge, openProject, PLUGINS_DIR, projectIdOfPage, projectPage, REPO_ROOT, waitForInteractive
} from '@forge/perf';
import type { PluginActivationRecord, PluginProfilerSnapshot } from '@forge/plugins/lib/common/profiler-protocol';

/**
 * Stage 7, plugins runtime (docs/stage7-design.md «Включение на проект», «Plugin Profiler»): the profiler hook
 * in the plugin host, the profiler view and commands, per-project enablement with a project reload, and the
 * `*` activation after the first paint. Built-in plugins plus the fixture plugins of e2e/fixtures/stage7-runtime.
 */

const FIXTURES = path.join(REPO_ROOT, 'e2e', 'fixtures', 'stage7-runtime');
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** The Plugins window's hook (commands with arguments) and the runtime's own (what this view loaded). */
type HookWindow = Window & {
    __forgePluginsTest?: { executeCommand(commandId: string, ...args: unknown[]): Promise<unknown> };
    __forgePluginsRuntimeTest?: { loadedPlugins(): string[]; languages(): string[] };
    __forgeBeforeReload?: boolean;
};

interface StarInfo {
    readonly activatedAt: number;
    readonly hostUptimeAtActivate: number;
    readonly hostStartedAt: number;
}

async function execute<T>(page: Page, id: string, ...args: unknown[]): Promise<T> {
    await page.waitForFunction(() => !!(window as HookWindow).__forgePluginsTest, undefined, { timeout: 60_000 });
    return page.evaluate(([commandId, commandArgs]) => (window as HookWindow).__forgePluginsTest!.executeCommand(commandId, ...commandArgs),
        [id, args] as const) as Promise<T>;
}

async function hook<T>(page: Page, read: 'loadedPlugins' | 'languages'): Promise<T> {
    await page.waitForFunction(() => !!(window as HookWindow).__forgePluginsRuntimeTest, undefined, { timeout: 60_000 });
    return page.evaluate(name => (window as HookWindow).__forgePluginsRuntimeTest![name](), read) as Promise<T>;
}

async function snapshot(page: Page): Promise<PluginProfilerSnapshot> {
    return execute<PluginProfilerSnapshot>(page, 'forge.plugins.profilerSnapshot');
}

/** Polls the profiler until `check` holds. */
async function waitForSnapshot(page: Page, check: (s: PluginProfilerSnapshot) => boolean, timeout = 90_000): Promise<PluginProfilerSnapshot> {
    const deadline = Date.now() + timeout;
    let last: PluginProfilerSnapshot | undefined;
    while (Date.now() < deadline) {
        last = await snapshot(page);
        if (check(last)) {
            return last;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Profiler snapshot condition not met: ${JSON.stringify(last)}`);
}

const record = (s: PluginProfilerSnapshot, id: string): PluginActivationRecord | undefined => s.plugins.find(r => r.id === id);

async function openPalette(page: Page): Promise<void> {
    await expect(async () => {
        await page.keyboard.press('F1');
        await expect(page.locator('.quick-input-widget')).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
}

async function runCommand(page: Page, label: string): Promise<void> {
    await openPalette(page);
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click();
}

async function runCommandAndPick(page: Page, label: string, itemText: string): Promise<void> {
    await runCommand(page, label);
    await page.keyboard.type(itemText, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: itemText }).first().click({ timeout: 30_000 });
    await expect(page.locator('.quick-input-widget')).toBeHidden();
}

/** Clicks "Reload Project" in the notification and waits for the reloaded view to be interactive. */
async function reloadFromNotification(page: Page, text: string): Promise<void> {
    const toast = page.locator('.theia-notification-list-item', { hasText: text }).first();
    await expect(toast).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => { (window as HookWindow).__forgeBeforeReload = true; });
    await toast.locator('.theia-button', { hasText: 'Reload Project' }).click();
    await page.waitForFunction(() => !(window as HookWindow).__forgeBeforeReload && !!(window as HookWindow).__forgePluginsRuntimeTest,
        undefined, { timeout: 120_000, polling: 100 });
    await waitForInteractive(page);
}

function copyFixtures(): { root: string; a: string; b: string } {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-runtime-')));
    for (const name of ['project-a', 'project-b']) {
        fs.cpSync(path.join(FIXTURES, name), path.join(root, name), { recursive: true });
    }
    return { root, a: path.join(root, 'project-a'), b: path.join(root, 'project-b') };
}

test.describe('stage 7: plugins runtime', () => {
    let launched: LaunchedApp | undefined;
    let folders: { root: string; a: string; b: string } | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
        if (folders) {
            fs.rmSync(folders.root, { recursive: true, force: true });
            folders = undefined;
        }
    });

    test('profiler, CPU profile, per-project disable / enable with a project reload, `*` after first paint', async () => {
        test.setTimeout(420_000);
        folders = copyFixtures();
        launched = await launchForge({
            workspace: folders.a,
            plugins: true,
            // The fixture plugins next to the built-ins (THEIA_DEFAULT_PLUGINS = plugins/).
            env: { THEIA_PLUGINS: `local-dir:${path.join(FIXTURES, 'plugins')}` }
        });
        const { app } = launched;
        const pageA = launched.window;
        await waitForInteractive(pageA);
        const idA = projectIdOfPage(pageA)!;
        expect(idA).toBeTruthy();

        // 1. The snapshot lists activated plugins with times: the `*` fixture, built-ins with code
        //    (npm: workspaceContains:package.json, GitLens: onStartupFinished), declarative built-ins.
        const first = await waitForSnapshot(pageA, s => s.available
            && record(s, 'forge-test.star')?.state === 'activated'
            && record(s, 'vscode.npm')?.state === 'activated'
            && record(s, 'eamodio.gitlens')?.state === 'activated');
        const star = record(first, 'forge-test.star')!;
        expect(star.loadMs).toBeGreaterThanOrEqual(0);
        expect(star.activateMs!).toBeGreaterThanOrEqual(25);
        expect(star.activationCpuMs!).toBeGreaterThanOrEqual(20);
        expect(star.heapDeltaMb).toBeDefined();
        for (const id of ['vscode.npm', 'eamodio.gitlens']) {
            const builtIn = record(first, id)!;
            expect(builtIn.loadMs, id).toBeGreaterThan(0);
            expect(builtIn.activateMs, id).toBeDefined();
            expect(builtIn.activationCpuMs, id).toBeDefined();
            expect(fs.existsSync(path.join(PLUGINS_DIR, id))).toBe(true);
        }
        expect(record(first, 'vscode.markdown')).toMatchObject({ state: 'activated', declarative: true });
        expect(first.hostPid).toBeGreaterThan(0);
        expect(first.memory!.processMb).toBeGreaterThan(20);
        expect(first.memory!.heapUsedMb).toBeGreaterThan(1);
        console.log(`[runtime] plugin host pid ${first.hostPid}: ${first.memory!.processMb} MB, heap ${first.memory!.heapUsedMb} MB, `
            + `hook overhead ${first.hookOverheadMs} ms; ${first.plugins.filter(p => !p.declarative).map(p => `${p.id} load ${p.loadMs} / activate ${p.activateMs} ms`).join('; ')}`);

        // 2. ТЗ technique 5: `*` plugins activate after the first paint of the window.
        const paint = await pageA.evaluate(() => {
            const byName = (name: string) => performance.getEntriesByName(name)[0];
            const fcp = byName('first-contentful-paint') ?? byName('first-paint');
            const layout = byName('forge:layout-ready');
            return {
                firstPaint: fcp ? performance.timeOrigin + fcp.startTime : undefined,
                layoutReady: layout ? performance.timeOrigin + layout.startTime : undefined
            };
        });
        const starInfo = await execute<StarInfo>(pageA, 'forgeTest.star.info');
        const starLoadEpoch = first.hostStartedAt! + star.startedAt!;
        console.log(`[runtime] first paint ${paint.firstPaint?.toFixed(0)}, layout ready ${paint.layoutReady?.toFixed(0)}, `
            + `'*' plugin load ${starLoadEpoch.toFixed(0)} (+${(starLoadEpoch - (paint.firstPaint ?? 0)).toFixed(0)} ms after first paint, `
            + `${(starLoadEpoch - (paint.layoutReady ?? 0)).toFixed(0)} ms vs layout ready), activate() at ${starInfo.activatedAt}, `
            + `plugin host uptime at activate ${starInfo.hostUptimeAtActivate.toFixed(0)} ms`);
        expect(paint.firstPaint).toBeDefined();
        expect(starInfo.activatedAt).toBeGreaterThan(paint.firstPaint!);
        expect(Math.abs(starInfo.hostStartedAt - first.hostStartedAt!)).toBeLessThan(5);

        // 3. forge.plugins.activate resolves with the record once activated / failed.
        const burner = await execute<PluginActivationRecord>(pageA, 'forge.plugins.activate', 'forge-test.burner');
        expect(burner).toMatchObject({ id: 'forge-test.burner', state: 'activated' });
        expect(burner.activateMs).toBeDefined();
        const failing = await execute<PluginActivationRecord>(pageA, 'forge.plugins.activate', 'forge-test.failing');
        expect(failing).toMatchObject({ id: 'forge-test.failing', state: 'failed' });
        expect(failing.error).toContain('activation failure on purpose');
        const theme = await execute<PluginActivationRecord>(pageA, 'forge.plugins.activate', 'vscode.theme-defaults');
        expect(theme).toMatchObject({ state: 'activated', declarative: true });

        // 4. Plugin Profiler view + "Record CPU Profile (10 s)" from the palette while the burner works.
        await runCommand(pageA, 'Plugin Profiler');
        const view = pageA.locator('.forge-plugin-profiler');
        await expect(view).toBeVisible({ timeout: 30_000 });
        await expect(view.locator('.forge-plugin-profiler-row[data-plugin-id="forge-test.star"]')).toHaveAttribute('data-state', 'activated', { timeout: 15_000 });
        await expect(view.locator('.forge-plugin-profiler-row[data-plugin-id="forge-test.failing"] [data-column="error"]')).toContainText('on purpose');
        await expect(view.locator('.forge-plugin-profiler-host')).toContainText('Plugin host pid');
        const burning = execute<number>(pageA, 'forgeTest.burn', 6_000);
        await runCommand(pageA, 'Record CPU Profile (10 s)');
        await expect(view).toHaveAttribute('data-recording', 'true', { timeout: 10_000 });
        await expect(view).toHaveAttribute('data-has-profile', 'true', { timeout: 40_000 });
        await burning;
        const profiled = await snapshot(pageA);
        const profile = profiled.lastCpuProfile!;
        const burnerShare = profile.plugins.find(p => p.id === 'forge-test.burner');
        console.log(`[runtime] CPU profile ${profile.durationMs} ms: busy ${profile.busyMs} ms, other ${profile.otherMs} ms, plugins ${JSON.stringify(profile.plugins)}`);
        expect(profile.durationMs).toBeGreaterThanOrEqual(9_500);
        expect(burnerShare?.selfMs ?? 0).toBeGreaterThan(1_500);
        await expect(view.locator('.forge-plugin-profiler-profile')).toContainText('CPU profile');
        await expect(view.locator('.forge-plugin-profiler-row[data-plugin-id="forge-test.burner"] [data-column="profile"]')).not.toHaveText('');

        // State to survive the project reload: an open editor.
        await pageA.keyboard.press(`${MOD}+P`);
        await pageA.keyboard.type('README.md', { delay: 20 });
        await pageA.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
        await pageA.keyboard.press('Enter');
        const readmeTab = pageA.locator('#theia-main-content-panel .lm-TabBar-tab', { hasText: 'README.md' });
        await expect(readmeTab.first()).toBeVisible({ timeout: 15_000 });

        // 5. A second project: its own plugin host (own pid), markdown enabled.
        const idB = await openProject(app, folders.b);
        const pageB = await projectPage(app, idB);
        await waitForInteractive(pageB);
        const snapshotB = await waitForSnapshot(pageB, s => s.available && record(s, 'forge-test.star')?.state === 'activated');
        expect(snapshotB.hostPid).not.toBe(first.hostPid);
        await expect.poll(() => hook<string[]>(pageB, 'languages'), { timeout: 30_000 }).toContain('markdown');
        await app.evaluate(async (_electron, id) =>
            (globalThis as unknown as { __forgeProjectsTest: { activate(id: string): Promise<void> } }).__forgeProjectsTest.activate(id), idA);

        // 6. Disable vscode.markdown for project A only (palette + quick pick), "Reload Project".
        expect(await hook<string[]>(pageA, 'languages')).toContain('markdown');
        await runCommandAndPick(pageA, 'Disable Plugin for This Project…', 'vscode.markdown');
        const forgeHome = path.join(launched.tempDir, 'forge-home');
        await expect.poll(() => {
            try {
                return JSON.parse(fs.readFileSync(path.join(forgeHome, 'projects', idA, 'plugins.json'), 'utf8')).disabled;
            } catch {
                return undefined;
            }
        }, { timeout: 10_000 }).toEqual(['vscode.markdown']);
        await reloadFromNotification(pageA, 'is disabled for this project');
        expect(projectIdOfPage(pageA)).toBe(idA);
        await expect.poll(() => hook<string[]>(pageA, 'loadedPlugins'), { timeout: 60_000 }).toContain('forge-test.star');
        expect(await hook<string[]>(pageA, 'loadedPlugins')).not.toContain('vscode.markdown');
        expect(await hook<string[]>(pageA, 'languages')).not.toContain('markdown');
        // The other project keeps it; the reloaded view kept its editor.
        expect(await hook<string[]>(pageB, 'languages')).toContain('markdown');
        expect(await hook<string[]>(pageB, 'loadedPlugins')).toContain('vscode.markdown');
        await expect(readmeTab.first()).toBeVisible({ timeout: 30_000 });
        const reloaded = await waitForSnapshot(pageA, s => s.available && record(s, 'forge-test.star')?.state === 'activated');
        expect(reloaded.hostPid).not.toBe(first.hostPid);
        expect(record(reloaded, 'vscode.markdown')).toBeUndefined();

        // 7. Enable it back.
        await runCommandAndPick(pageA, 'Enable Plugin for This Project…', 'vscode.markdown');
        await reloadFromNotification(pageA, 'is enabled for this project');
        await expect.poll(() => hook<string[]>(pageA, 'languages'), { timeout: 60_000 }).toContain('markdown');
        expect(await hook<string[]>(pageA, 'loadedPlugins')).toContain('vscode.markdown');
    });

    // Overhead of the hook on plugin host startup: FORGE_E2E_HOOK_OVERHEAD=1 (A/B, several launches; not in `yarn e2e`).
    test('profiler hook overhead on plugin host startup', async () => {
        test.skip(process.env.FORGE_E2E_HOOK_OVERHEAD !== '1', 'set FORGE_E2E_HOOK_OVERHEAD=1');
        test.setTimeout(900_000);
        const runs = Number(process.env.FORGE_E2E_HOOK_RUNS ?? 4);
        const results: Record<'on' | 'off', number[]> = { on: [], off: [] };
        const overheads: number[] = [];
        for (let i = 0; i < runs * 2; i++) {
            const mode = i % 2 === 0 ? 'off' : 'on';
            folders = copyFixtures();
            launched = await launchForge({
                workspace: folders.a,
                plugins: true,
                env: { THEIA_PLUGINS: `local-dir:${path.join(FIXTURES, 'plugins')}`, ...(mode === 'off' ? { FORGE_PLUGIN_PROFILER: '0' } : {}) }
            });
            await waitForInteractive(launched.window);
            let info: StarInfo | undefined;
            for (let attempt = 0; attempt < 120 && !info; attempt++) {
                info = await execute<StarInfo | undefined>(launched.window, 'forgeTest.star.info').catch(() => undefined);
                if (!info) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }
            if (!info) {
                throw new Error('The `*` fixture plugin did not activate');
            }
            results[mode].push(info.hostUptimeAtActivate);
            if (mode === 'on') {
                const s = await waitForSnapshot(launched.window, x => x.available && record(x, 'eamodio.gitlens')?.state === 'activated');
                overheads.push(s.hookOverheadMs ?? 0);
            }
            await killForge(launched);
            launched = undefined;
            fs.rmSync(folders.root, { recursive: true, force: true });
            folders = undefined;
        }
        const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        console.log(`[overhead] plugin host start → '*' activate(): without hook ${results.off.map(v => v.toFixed(0)).join(', ')} (median ${median(results.off).toFixed(0)} ms); `
            + `with hook ${results.on.map(v => v.toFixed(0)).join(', ')} (median ${median(results.on).toFixed(0)} ms); `
            + `hook self time after GitLens activated: ${overheads.map(v => v.toFixed(1)).join(', ')} ms`);
    });
});
