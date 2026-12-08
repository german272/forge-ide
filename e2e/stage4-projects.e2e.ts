import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ElectronApplication, expect, Page, test } from '@playwright/test';
import { ForgeMeasure } from '@forge/core';
import {
    hibernateProject, killForge, LaunchedApp, launchForge, launchSecondInstance, latestProjectMeasure,
    openProject, projectPage, projectsSnapshot, SnapshotLike, waitForInteractive
} from '@forge/perf';

/**
 * Stage 4 acceptance: project tabs in the title bar, Recent Projects, `forge <path>` into the same window,
 * a plugin host per project that sees only its project, active / warm / hibernated with switch and wake
 * budgets, background terminals (red dot), and a restart that restores every tab with its state.
 * Main process hook: globalThis.__forgeProjectsTest (packages/projects/src/electron-main).
 */

const TAB = '.forge-project-tab';
const EDITOR_TAB = '#theia-main-content-panel .lm-TabBar-tab';

function createProject(name: string, files: Record<string, string> = {}): string {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `forge-e2e-${name}-`)));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, private: true }, undefined, 2));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'index.ts'), `export const project = '${name}';\n`);
    for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content);
    }
    return root;
}

/** A VS Code extension that writes what its plugin host sees into every workspace folder it is given. */
function createProbePlugin(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-plugins-'));
    // An unpacked extension folder: Theia reads `<folder>/package.json` (an `extension/` subfolder needs a vsixmanifest).
    const ext = path.join(dir, 'forge.probe');
    fs.mkdirSync(ext, { recursive: true });
    fs.writeFileSync(path.join(ext, 'package.json'), JSON.stringify({
        name: 'probe', publisher: 'forge', version: '0.0.1', displayName: 'Forge probe',
        engines: { vscode: '^1.50.0' }, activationEvents: ['*'], main: './extension.js'
    }, undefined, 2));
    fs.writeFileSync(path.join(ext, 'extension.js'), [
        "const vscode = require('vscode');",
        "const fs = require('fs');",
        "const path = require('path');",
        'exports.activate = async () => {',
        '    const folders = (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath);',
        "    const files = (await vscode.workspace.findFiles('**/*.ts')).map(u => u.fsPath);",
        '    for (const folder of folders) {',
        "        fs.writeFileSync(path.join(folder, '.forge-plugin-probe.json'), JSON.stringify({ pid: process.pid, folders, files }));",
        '    }',
        '};'
    ].join('\n'));
    return dir;
}

interface Probe {
    readonly pid: number;
    readonly folders: readonly string[];
    readonly files: readonly string[];
}

async function readProbe(root: string, timeout = 60_000): Promise<Probe> {
    const file = path.join(root, '.forge-plugin-probe.json');
    await expect.poll(() => fs.existsSync(file), { timeout }).toBe(true);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Probe;
}

function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

async function tabIds(page: Page): Promise<string[]> {
    return page.locator(TAB).evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-project-id') ?? ''));
}

async function waitForSnapshot(app: ElectronApplication, check: (s: SnapshotLike) => boolean, timeout = 30_000): Promise<SnapshotLike> {
    let last: SnapshotLike | undefined;
    await expect.poll(async () => {
        last = await projectsSnapshot(app);
        return check(last);
    }, { timeout }).toBe(true);
    return last!;
}

interface TerminalHook {
    sessions(): readonly { readonly id: string; readonly activity: string }[];
    send(sessionId: string, text: string): Promise<void>;
    bufferText(sessionId: string): string;
}
type HookWindow = Window & { __forgeTerminalTest?: TerminalHook };

async function firstSession(page: Page): Promise<string> {
    const handle = await page.waitForFunction(() => (window as HookWindow).__forgeTerminalTest?.sessions()[0]?.id, undefined, { timeout: 30_000 });
    return String(await handle.jsonValue());
}

/** Opens the terminal panel (first strip item) if it is closed and waits for the prompt; the hook reads the xterm. */
async function openTerminal(page: Page, sessionId: string): Promise<void> {
    if (!await page.locator('#forge-terminal-panel').isVisible()) {
        await page.locator('#forge-terminal-strip .forge-terminal-strip-item').first().click();
        await expect(page.locator('#forge-terminal-panel')).toBeVisible();
    }
    await expect.poll(async () => (await bufferText(page, sessionId)).trim().length, { timeout: 15_000 }).toBeGreaterThan(0);
}

async function send(page: Page, sessionId: string, text: string): Promise<void> {
    await page.evaluate(([id, data]) => (window as HookWindow).__forgeTerminalTest?.send(id, data), [sessionId, text] as const);
}

async function bufferText(page: Page, sessionId: string): Promise<string> {
    return page.evaluate(id => (window as HookWindow).__forgeTerminalTest?.bufferText(id) ?? '', sessionId);
}

test.describe.serial('stage 4: multi-project', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('project tabs, Recent Projects, reopen without duplicates, forge <path> into the same window', async () => {
        const a = createProject('alpha');
        const b = createProject('beta');
        const c = createProject('gamma');
        launched = await launchForge({ workspace: a, plugins: false });
        const { app } = launched;
        const pageA = launched.window;
        await waitForInteractive(pageA);
        await expect(pageA.locator(TAB)).toHaveCount(1);
        await expect(pageA.locator(`${TAB}.forge-active .forge-project-name`)).toHaveText(path.basename(a));

        // [+] opens the Recent Projects popup.
        await pageA.locator('.forge-project-add').click();
        const popup = pageA.locator('.forge-recent-projects');
        await expect(popup).toBeVisible();
        await expect(popup.getByText('Open Folder…')).toBeVisible();
        await expect(popup.getByText('Clone Repository…')).toBeVisible();
        // One focus ring: the search field shows it, the input inside does not draw a second one.
        const search = popup.locator('.forge-recent-search-input');
        await expect(search).toBeFocused();
        expect(await search.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('none');
        await pageA.keyboard.press('Escape');
        await expect(popup).toBeHidden();

        // A second project opens as a new tab in the same window and becomes active.
        const idB = await openProject(app, b);
        const pageB = await projectPage(app, idB);
        await waitForInteractive(pageB);
        await expect(pageB.locator(TAB)).toHaveCount(2);
        await expect(pageB.locator(`${TAB}.forge-active`)).toHaveAttribute('data-project-id', idB);
        expect(app.windows().length).toBeGreaterThanOrEqual(2);
        expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

        // Opening an already open path switches to its tab, no duplicate.
        const idA = (await projectsSnapshot(app)).projects.find(p => p.root === a)!.id;
        expect(await openProject(app, a)).toBe(idA);
        const snapshot = await waitForSnapshot(app, s => s.activeId === idA);
        expect(snapshot.projects).toHaveLength(2);

        // `forge <path>` from a terminal: the second instance hands the path over and exits.
        const exitCode = await launchSecondInstance(launched, c);
        expect(exitCode).toBe(0);
        const withC = await waitForSnapshot(app, s => s.projects.some(p => p.root === c) && s.projects.find(p => p.root === c)!.id === s.activeId);
        const pageC = await projectPage(app, withC.activeId!);
        await waitForInteractive(pageC);
        expect(await tabIds(pageC)).toEqual(withC.projects.map(p => p.id));

        // Ctrl+Alt+1 (macOS ⌥⌘1) switches by number; Ctrl+Tab goes back to the previous project.
        await pageC.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+1' : 'Control+Alt+1');
        await waitForSnapshot(app, s => s.activeId === withC.projects[0].id);
        const page1 = await projectPage(app, withC.projects[0].id);
        await page1.keyboard.press('Control+Tab');
        await waitForSnapshot(app, s => s.activeId === withC.activeId);

        // Closing a tab (middle click) moves the project to Recent Projects.
        await pageC.locator(`${TAB}[data-project-id="${idB}"]`).click({ button: 'middle' });
        const afterClose = await waitForSnapshot(app, s => !s.projects.some(p => p.id === idB));
        expect(afterClose.recent.some(r => r.root === b)).toBe(true);
        await pageC.locator('.forge-project-add').click();
        await expect(pageC.locator('.forge-recent-projects')).toContainText(path.basename(b));
        await pageC.keyboard.press('Escape');
    });

    test('each project has its own plugin host that sees only its own project', async () => {
        const a = createProject('plugin-a', { 'src/only-in-a.ts': 'export {};\n' });
        const b = createProject('plugin-b', { 'src/only-in-b.ts': 'export {};\n' });
        launched = await launchForge({ workspace: a, plugins: false, pluginsDir: createProbePlugin() });
        const { app } = launched;
        await waitForInteractive(launched.window);
        const idB = await openProject(app, b);
        await waitForInteractive(await projectPage(app, idB));

        const probeA = await readProbe(a);
        const probeB = await readProbe(b);
        expect(probeA.folders).toEqual([a]);
        expect(probeB.folders).toEqual([b]);
        expect(probeA.pid).not.toBe(probeB.pid);
        expect(probeA.files.some(f => f.endsWith('only-in-a.ts'))).toBe(true);
        expect(probeA.files.some(f => f.startsWith(b))).toBe(false);
        expect(probeB.files.some(f => f.startsWith(a))).toBe(false);

        // Hibernating a project stops its plugin host; waking starts a new one.
        const idA = (await projectsSnapshot(app)).projects.find(p => p.root === a)!.id;
        await hibernateProject(app, idA);
        await expect.poll(() => isAlive(probeA.pid), { timeout: 15_000 }).toBe(false);
        expect(isAlive(probeB.pid)).toBe(true);
        fs.rmSync(path.join(a, '.forge-plugin-probe.json'));
        const pageB = await projectPage(app, idB);
        await pageB.locator(`${TAB}[data-project-id="${idA}"]`).click();
        const woken = await readProbe(a);
        expect(woken.pid).not.toBe(probeA.pid);
        expect(woken.folders).toEqual([a]);
    });

    test('active / warm / hibernated: switch and wake budgets, background terminals and the red dot', async () => {
        const roots = ['one', 'two', 'three'].map(name => createProject(name));
        // Through user settings: every view that becomes active sends its preferences to main.
        launched = await launchForge({
            workspace: roots[0], plugins: false,
            settings: { 'forge.projects.warmLimit': 1, 'forge.projects.hibernateAfterMinutes': 60 }
        });
        const { app } = launched;
        await waitForInteractive(launched.window);
        const ids = [(await projectsSnapshot(app)).activeId!];
        for (const root of roots.slice(1)) {
            const id = await openProject(app, root);
            await waitForInteractive(await projectPage(app, id));
            ids.push(id);
        }
        // Warm limit 1: three → active, two → warm, one → hibernated (LRU).
        const states = await waitForSnapshot(app, s => s.projects.find(p => p.id === ids[0])?.state === 'hibernated');
        expect(states.projects.map(p => p.state)).toEqual(['hibernated', 'warm', 'active']);
        const pageThree = await projectPage(app, ids[2]);
        await expect(pageThree.locator(`${TAB}[data-project-id="${ids[0]}"]`)).toHaveClass(/forge-hibernated/);

        // Switch to the warm project by clicking its tab: budget 100 ms.
        await pageThree.locator(`${TAB}[data-project-id="${ids[1]}"]`).click();
        const pageTwo = await projectPage(app, ids[1]);
        await expect.poll(() => latestProjectMeasure(pageTwo, ForgeMeasure.ProjectSwitch).then(d => d?.durationMs ?? -1), { timeout: 10_000 }).toBeGreaterThan(0);
        const switchMs = (await latestProjectMeasure(pageTwo, ForgeMeasure.ProjectSwitch))!.durationMs;
        console.log(`project switch: ${switchMs.toFixed(0)} ms`);
        expect(switchMs).toBeLessThan(100);

        // A command in a background project keeps running and its failure shows a red dot on that tab.
        const sessionTwo = await firstSession(pageTwo);
        await openTerminal(pageTwo, sessionTwo);
        await send(pageTwo, sessionTwo, 'for i in 1 2 3 4 5 6; do echo tick-$i; sleep 0.5; done; false\r');
        await pageTwo.locator(`${TAB}[data-project-id="${ids[2]}"]`).click();
        await waitForSnapshot(app, s => s.activeId === ids[2]);
        await expect(pageThree.locator(`${TAB}[data-project-id="${ids[1]}"] .forge-project-failed`)).toBeVisible({ timeout: 15_000 });
        expect(await bufferText(pageTwo, sessionTwo)).toContain('tick-6');
        await pageThree.locator(`${TAB}[data-project-id="${ids[1]}"]`).click();
        await expect(pageTwo.locator(`${TAB}[data-project-id="${ids[1]}"] .forge-project-failed`)).toHaveCount(0);

        // A hibernated project's terminal process lives on; waking re-attaches to it. Budget 1.5 s.
        await send(pageTwo, sessionTwo, 'for i in $(seq 1 40); do echo bg-$i; sleep 0.25; done\r');
        await pageTwo.locator(`${TAB}[data-project-id="${ids[2]}"]`).click();
        await waitForSnapshot(app, s => s.activeId === ids[2]);
        await hibernateProject(app, ids[1]);
        await waitForSnapshot(app, s => s.projects.find(p => p.id === ids[1])?.state === 'hibernated');
        await new Promise(resolve => setTimeout(resolve, 2000));
        await pageThree.locator(`${TAB}[data-project-id="${ids[1]}"]`).click();
        const wokenTwo = await projectPage(app, ids[1]);
        await expect.poll(() => latestProjectMeasure(wokenTwo, ForgeMeasure.ProjectWake).then(d => d?.durationMs ?? -1), { timeout: 15_000 }).toBeGreaterThan(0);
        const wakeMs = (await latestProjectMeasure(wokenTwo, ForgeMeasure.ProjectWake))!.durationMs;
        console.log(`project wake: ${wakeMs.toFixed(0)} ms`);
        expect(wakeMs).toBeLessThan(1500);
        const wokenSession = await firstSession(wokenTwo);
        expect(wokenSession).toBe(sessionTwo);
        await openTerminal(wokenTwo, wokenSession);
        await expect.poll(() => bufferText(wokenTwo, wokenSession), { timeout: 15_000 }).toContain('bg-40');
        expect(await bufferText(wokenTwo, wokenSession)).toContain('bg-5');
    });

    test('a restart restores every tab with its state', async () => {
        const roots = ['restore-a', 'restore-b', 'restore-c'].map(name => createProject(name, { 'src/deep/nested.ts': 'export const nested = 1;\n' }));
        const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-profile-'));
        try {
            launched = await launchForge({ workspace: roots[0], plugins: false, profileDir });
            let app = launched.app;
            await waitForInteractive(launched.window);
            const ids = [(await projectsSnapshot(app)).activeId!];
            for (const root of roots.slice(1)) {
                const id = await openProject(app, root);
                await waitForInteractive(await projectPage(app, id));
                ids.push(id);
            }
            // State in project B: an open editor; then make A active again.
            const pageB = await projectPage(app, ids[1]);
            await pageB.locator(`${TAB}[data-project-id="${ids[1]}"]`).click();
            await waitForSnapshot(app, s => s.activeId === ids[1]);
            await pageB.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P');
            await pageB.keyboard.type('nested.ts', { delay: 20 });
            await pageB.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
            await pageB.keyboard.press('Enter');
            await expect(pageB.locator(EDITOR_TAB).filter({ hasText: 'nested.ts' }).first()).toBeVisible({ timeout: 15_000 });
            await pageB.locator(`${TAB}[data-project-id="${ids[0]}"]`).click();
            await waitForSnapshot(app, s => s.activeId === ids[0]);
            const before = await projectsSnapshot(app);

            // Graceful quit: every view stores its state, the session keeps all tabs.
            const closed = new Promise<void>(resolve => app.process().once('exit', () => resolve()));
            await app.evaluate(({ app: electronApp }) => { setTimeout(() => electronApp.quit(), 0); });
            await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 20_000))]);
            await killForge(launched);
            launched = undefined;

            launched = await launchForge({ plugins: false, profileDir });
            app = launched.app;
            await waitForInteractive(launched.window);
            const after = await projectsSnapshot(app);
            expect(after.projects.map(p => p.id)).toEqual(before.projects.map(p => p.id));
            expect(after.projects.map(p => p.root)).toEqual(roots);
            expect(after.activeId).toBe(ids[0]);
            // "Active at once, the others lazily": restored background tabs sleep until clicked.
            expect(after.projects.filter(p => p.id !== ids[0]).every(p => p.state === 'hibernated')).toBe(true);

            const pageA = await projectPage(app, ids[0]);
            await pageA.locator(`${TAB}[data-project-id="${ids[1]}"]`).click();
            const restoredB = await projectPage(app, ids[1]);
            await waitForInteractive(restoredB);
            await expect(restoredB.locator(EDITOR_TAB).filter({ hasText: 'nested.ts' }).first()).toBeVisible({ timeout: 15_000 });
            const forgeHome = await app.evaluate(() => (globalThis as { __forgeProjectsTest?: { forgeHome(): string } }).__forgeProjectsTest!.forgeHome());
            expect(fs.existsSync(path.join(forgeHome, 'session.json'))).toBe(true);
            expect(fs.existsSync(path.join(forgeHome, 'projects', ids[1], 'state.json'))).toBe(true);
        } finally {
            if (launched) {
                await killForge(launched);
                launched = undefined;
            }
            fs.rmSync(profileDir, { recursive: true, force: true });
        }
    });
});
