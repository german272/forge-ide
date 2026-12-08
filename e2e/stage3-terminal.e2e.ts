import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Locator, Page, test } from '@playwright/test';
import { ForgeMeasure } from '@forge/core';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Stage 3 acceptance: terminal strip, warm first terminal, panel budget, project scripts (title bar
 * run configurations) with auto names / badges, splits, shell integration indicators and restore after a restart.
 * DOM contract: packages/terminal/src/browser/terminal-service-api.ts (TerminalDom);
 * terminal text is read through `window.__forgeTerminalTest` (WebGL xterm has no DOM text).
 */

interface TestTab {
    readonly id: string;
    readonly name: string;
    readonly nameLocked: boolean;
    readonly activeSessionId: string;
    readonly layout: { readonly kind: string; readonly children?: readonly unknown[] };
}

interface TestSession {
    readonly id: string;
    readonly activity: string;
    readonly needsRestart?: boolean;
    readonly command?: string;
}

interface TerminalHook {
    bufferText(sessionId: string): string;
    tabs(): readonly TestTab[];
    sessions(): readonly TestSession[];
    send(sessionId: string, text: string): Promise<void>;
}

type HookWindow = Window & { __forgeTerminalTest?: TerminalHook };

const STRIP = '#forge-terminal-strip';
const STRIP_ITEM = `${STRIP} .forge-terminal-strip-item`;
const PANEL = '#forge-terminal-panel';
const RUN_CONFIG = '.forge-run-group .forge-run-config';
const RUN_BUTTON = '.forge-run-group .forge-run';
const STOP_BUTTON = '.forge-run-group .forge-stop';
const RUN_MENU = '#forge-run-menu';

function createWorkspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-terminal-'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
        name: 'terminal-fixture',
        private: true,
        scripts: {
            hello: 'node -e "console.log(\'hello from script\')"',
            slow: 'node -e "setTimeout(() => console.log(\'slow done\'), 1500)"',
            broken: 'node -e "process.exit(3)"'
        }
    }, undefined, 2));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const answer = 42;\n');
    return root;
}

async function tabs(window: Page): Promise<readonly TestTab[]> {
    return window.evaluate(() => (window as HookWindow).__forgeTerminalTest?.tabs() ?? []);
}

async function sessions(window: Page): Promise<readonly TestSession[]> {
    return window.evaluate(() => (window as HookWindow).__forgeTerminalTest?.sessions() ?? []);
}

async function bufferText(window: Page, sessionId: string): Promise<string> {
    return window.evaluate(id => (window as HookWindow).__forgeTerminalTest?.bufferText(id) ?? '', sessionId);
}

async function send(window: Page, sessionId: string, text: string): Promise<void> {
    await window.evaluate(([id, data]) => (window as HookWindow).__forgeTerminalTest?.send(id, data), [sessionId, text] as const);
}

async function latestMeasure(window: Page, name: string): Promise<number | undefined> {
    return window.evaluate(n => {
        const entries = performance.getEntriesByName(n, 'measure');
        return entries.length > 0 ? entries[entries.length - 1].duration : undefined;
    }, name);
}

async function measureCount(window: Page, name: string): Promise<number> {
    return window.evaluate(n => performance.getEntriesByName(n, 'measure').length, name);
}

function stripItem(window: Page, name: string): Locator {
    return window.locator(STRIP_ITEM, { hasText: name });
}

async function activeSessionOf(window: Page, name: string): Promise<string> {
    const tab = (await tabs(window)).find(candidate => candidate.name === name);
    expect(tab, `tab ${name}`).toBeTruthy();
    return tab!.activeSessionId;
}

/** Project scripts are run configurations of the title bar: [config ▾] opens a dropdown under it. */
async function openRunMenu(window: Page): Promise<Locator> {
    await window.locator(RUN_CONFIG).click();
    const menu = window.locator(RUN_MENU);
    await expect(menu).toBeVisible();
    return menu;
}

function runMenuItem(window: Page, name: string): Locator {
    return window.locator(`${RUN_MENU} .forge-run-menu-item[data-label="${name}"]`);
}

/** Selects a script with a click on its row (closes the dropdown), then runs it with the title bar ▶. */
async function runScript(window: Page, name: string): Promise<void> {
    await openRunMenu(window);
    await runMenuItem(window, name).click();
    await expect(window.locator(RUN_MENU)).toBeHidden();
    await expect(window.locator(`${RUN_CONFIG} .forge-run-config-name`)).toHaveText(name);
    await window.locator(RUN_BUTTON).click();
}

async function gracefulQuit(launched: LaunchedApp): Promise<void> {
    const app = launched.app;
    const closed = app.waitForEvent('close', { timeout: 20_000 }).catch(() => undefined);
    await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined);
    await closed;
    await killForge(launched);
}

test('stage 3 terminals: strip, warm first terminal, scripts, badges, splits, restore', async () => {
    const workspace = createWorkspace();
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-terminal-profile-'));
    try {
        let launched = await launchForge({ workspace, plugins: false, profileDir });
        try {
            const { window } = launched;
            await waitForInteractive(window);

            // 1. The strip is always visible with the project's first terminal; the panel is closed.
            await expect(window.locator(STRIP)).toBeVisible({ timeout: 30_000 });
            await expect(window.locator(STRIP_ITEM)).toHaveCount(1, { timeout: 30_000 });
            await expect(window.locator(PANEL)).toBeHidden();

            // 2. One click opens the warm first terminal with its prompt, in budget.
            const first = window.locator(STRIP_ITEM).first();
            const firstName = (await first.innerText()).trim();
            await first.click();
            await expect(window.locator(PANEL)).toBeVisible();
            const firstSession = (await tabs(window))[0].activeSessionId;
            await expect.poll(async () => (await bufferText(window, firstSession)).trim().length, { timeout: 15_000 }).toBeGreaterThan(0);
            await expect.poll(() => latestMeasure(window, ForgeMeasure.TerminalPanelOpen)).toBeDefined();
            const firstPrompt = await latestMeasure(window, ForgeMeasure.TerminalFirstPrompt);
            console.log(`terminal panel open ${(await latestMeasure(window, ForgeMeasure.TerminalPanelOpen))?.toFixed(1)} ms, first prompt ${firstPrompt?.toFixed(1)} ms`);

            // Hide / show with Alt+F12 stays in the 50 ms budget (warm widget).
            const hidesBefore = await measureCount(window, ForgeMeasure.TerminalPanelHide);
            await window.keyboard.press('Alt+F12');
            await expect(window.locator(PANEL)).toBeHidden();
            await expect.poll(() => measureCount(window, ForgeMeasure.TerminalPanelHide), { timeout: 5_000 }).toBeGreaterThan(hidesBefore);
            const opensBefore = await measureCount(window, ForgeMeasure.TerminalPanelOpen);
            await window.keyboard.press('Alt+F12');
            await expect(window.locator(PANEL)).toBeVisible();
            await expect.poll(() => measureCount(window, ForgeMeasure.TerminalPanelOpen), { timeout: 5_000 }).toBeGreaterThan(opensBefore);
            const hideMs = await latestMeasure(window, ForgeMeasure.TerminalPanelHide);
            const openMs = await latestMeasure(window, ForgeMeasure.TerminalPanelOpen);
            console.log(`Alt+F12: hide ${hideMs?.toFixed(1)} ms, show ${openMs?.toFixed(1)} ms`);
            expect(hideMs).toBeLessThanOrEqual(50);
            expect(openMs).toBeLessThanOrEqual(50);

            // Clicking the active terminal while the panel is open hides the panel.
            await first.click();
            await expect(window.locator(PANEL)).toBeHidden();
            await first.click();
            await expect(window.locator(PANEL)).toBeVisible();

            // 3. Shell integration drives the indicators: error, then success.
            await send(window, firstSession, 'false\r');
            await expect(stripItem(window, firstName)).toHaveAttribute('data-activity', 'error', { timeout: 15_000 });
            await send(window, firstSession, 'true\r');
            await expect(stripItem(window, firstName)).toHaveAttribute('data-activity', 'success', { timeout: 15_000 });

            // 4. Project scripts: run configurations in the title bar, a named terminal per script, no duplicates.
            await expect(window.locator(RUN_CONFIG)).toBeEnabled({ timeout: 30_000 });
            await expect(window.locator(`${PANEL} .forge-terminal-script`)).toHaveCount(0);
            await runScript(window, 'hello');
            await expect(stripItem(window, 'hello')).toHaveCount(1, { timeout: 15_000 });
            const helloSession = await activeSessionOf(window, 'hello');
            try {
                await expect(stripItem(window, 'hello')).toHaveAttribute('data-activity', 'success', { timeout: 30_000 });
            } catch (error) {
                console.log(`hello terminal text:\n${await bufferText(window, helloSession)}`);
                throw error;
            }
            await expect.poll(() => bufferText(window, helloSession), { timeout: 15_000 }).toContain('hello from script');
            await window.locator(RUN_BUTTON).click();
            await expect(stripItem(window, 'hello')).toHaveCount(1);

            // The dropdown lists every script with ▶; the ▶ of a row runs it right away (red indicator: it fails).
            await openRunMenu(window);
            await expect(window.locator(`${RUN_MENU} .forge-run-menu-item`)).toHaveCount(3);
            await expect(window.locator(`${RUN_MENU} .forge-run-menu-group`).first()).toHaveText('package.json');
            await runMenuItem(window, 'broken').locator('.forge-run-menu-run').click();
            await expect(window.locator(RUN_MENU)).toBeHidden();
            await expect(stripItem(window, 'broken')).toHaveAttribute('data-activity', 'error', { timeout: 30_000 });
            await expect(window.locator(RUN_CONFIG)).toHaveAttribute('data-state', 'error');

            // 5. A command that finishes while the panel is hidden leaves a badge.
            // Keyboard: typing filters, Enter selects; a pin moves the script into "Pinned".
            await openRunMenu(window);
            await window.keyboard.type('slo');
            await expect(window.locator(`${RUN_MENU} .forge-run-menu-item`)).toHaveCount(1);
            await window.keyboard.press('Escape');
            await expect(window.locator(`${RUN_MENU} .forge-run-menu-item`)).toHaveCount(3);
            await runMenuItem(window, 'slow').hover();
            await runMenuItem(window, 'slow').locator('.forge-run-menu-pin').click();
            await expect(window.locator(`${RUN_MENU} .forge-run-menu-group`).first()).toHaveText('Pinned');
            await window.keyboard.type('slow');
            await window.keyboard.press('Enter');
            await expect(window.locator(RUN_MENU)).toBeHidden();
            await expect(window.locator(`${RUN_CONFIG} .forge-run-config-name`)).toHaveText('slow');
            await window.locator(RUN_BUTTON).click();
            await expect(stripItem(window, 'slow')).toHaveAttribute('data-activity', 'running', { timeout: 15_000 });
            await expect(window.locator(STOP_BUTTON)).toBeEnabled();
            await window.keyboard.press('Alt+F12');
            await expect(window.locator(PANEL)).toBeHidden();
            await expect(stripItem(window, 'slow').locator('.forge-terminal-strip-badge')).toBeVisible({ timeout: 15_000 });
            await stripItem(window, 'slow').click();
            await expect(window.locator(PANEL)).toBeVisible();
            await expect(stripItem(window, 'slow').locator('.forge-terminal-strip-badge')).toHaveCount(0);

            // Auto name from the command typed in a plain shell.
            await window.locator('#forge-terminal-strip-add').click();
            await expect(window.locator(STRIP_ITEM)).toHaveCount(5, { timeout: 15_000 });
            const plainTab = (await tabs(window)).at(-1)!;
            await send(window, plainTab.activeSessionId, 'sleep 30\r');
            await expect(stripItem(window, 'sleep')).toHaveAttribute('data-activity', 'running', { timeout: 15_000 });

            // 6. Split right: two panes in the tab.
            await stripItem(window, firstName).click();
            await expect(window.locator(PANEL)).toBeVisible();
            // No split / maximize buttons in the header: Cmd+Shift+D (Ctrl+Shift+D) in the focused terminal.
            await expect(window.locator(`${PANEL} .forge-terminal-split-right, ${PANEL} .forge-terminal-panel-maximize`)).toHaveCount(0);
            await window.keyboard.press('ControlOrMeta+Shift+D');
            await expect(window.locator(`${PANEL} .forge-terminal-session:visible`)).toHaveCount(2, { timeout: 15_000 });
        } finally {
            // Graceful quit: the terminal state is stored for the restart below.
            await gracefulQuit(launched);
        }

        // 7. After a restart: the same terminals with names and splits; the long command is grey with Restart.
        launched = await launchForge({ workspace, plugins: false, profileDir });
        try {
            const { window } = launched;
            await waitForInteractive(window);
            await expect(window.locator(STRIP_ITEM)).toHaveCount(5, { timeout: 30_000 });
            for (const name of ['hello', 'broken', 'slow', 'sleep']) {
                await expect(stripItem(window, name)).toHaveCount(1);
            }
            const splitTab = (await tabs(window)).find(tab => tab.layout.kind === 'split');
            expect(splitTab, 'split tab restored').toBeTruthy();
            const sleepSession = (await sessions(window)).find(session => session.command?.startsWith('sleep'));
            expect(sleepSession?.needsRestart).toBe(true);
            await expect(stripItem(window, 'sleep')).toHaveAttribute('data-activity', 'stopped');
            await stripItem(window, 'sleep').click();
            await expect(window.locator(`${PANEL} .forge-terminal-restart`).first()).toBeVisible();
        } finally {
            await killForge(launched);
        }
    } finally {
        fs.rmSync(profileDir, { recursive: true, force: true });
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
