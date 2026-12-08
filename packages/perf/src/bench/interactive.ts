import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Page } from '@playwright/test';
import { ForgeMeasure, ForgeMeasureName, median } from '@forge/core';
import { killForge, launchForge, waitForInteractive } from './launch.js';

/**
 * Benchmarks of interactive operations with a budget (stage 2+). Features record
 * `performance.measure` entries named in ForgeMeasure; these helpers trigger the operation
 * through the UI and read the measure back. DOM contracts:
 * - tree: rows `#forge-project-tree [role=treeitem][data-path=…]`, a click toggles a folder;
 * - search: `#forge-find-popup .forge-find-input`, rows `.forge-find-row`.
 */

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const TREE_FIXTURE_FILES = 10_000;
const TREE_FIXTURE_FOLDER = 'big';

/** A throwaway workspace with one folder of 10 000 files, created once and reused. */
export function ensureTreeFixture(): string {
    const root = path.join(os.tmpdir(), `forge-bench-tree-${TREE_FIXTURE_FILES}`);
    const folder = path.join(root, TREE_FIXTURE_FOLDER);
    if (!fs.existsSync(folder) || fs.readdirSync(folder).length !== TREE_FIXTURE_FILES) {
        fs.mkdirSync(folder, { recursive: true });
        for (let i = 0; i < TREE_FIXTURE_FILES; i++) {
            fs.writeFileSync(path.join(folder, `file-${String(i).padStart(5, '0')}.ts`), `export const value${i} = ${i};\n`);
        }
        fs.writeFileSync(path.join(root, 'README.md'), '# tree benchmark fixture\n');
    }
    return root;
}

async function measureCount(window: Page, name: ForgeMeasureName): Promise<number> {
    return window.evaluate(n => performance.getEntriesByName(n, 'measure').length, name);
}

/** Waits for a measure newer than `previousCount` entries and returns its duration in ms. */
async function nextMeasure(window: Page, name: ForgeMeasureName, previousCount: number, timeout = 30_000): Promise<number> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const duration = await window.evaluate(([n, count]) => {
            const entries = performance.getEntriesByName(n as string, 'measure');
            return entries.length > (count as number) ? entries[entries.length - 1].duration : undefined;
        }, [name, previousCount] as const);
        if (duration !== undefined) {
            return duration;
        }
        await sleep(25);
    }
    throw new Error(`No new '${name}' measure within ${timeout} ms`);
}

/** Median of `times` expands of the 10 000-file folder in a dedicated fixture workspace. */
export async function benchTreeExpand(times = 3): Promise<number> {
    const launched = await launchForge({ workspace: ensureTreeFixture(), plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        const row = window.locator(`#forge-project-tree [role=treeitem][data-path="${TREE_FIXTURE_FOLDER}"]`);
        await row.waitFor({ timeout: 30_000 });
        const samples: number[] = [];
        for (let i = 0; i < times; i++) {
            const before = await measureCount(window, ForgeMeasure.TreeExpand);
            await row.click();
            samples.push(await nextMeasure(window, ForgeMeasure.TreeExpand, before));
            await sleep(300);
            await row.click(); // collapse again
            await sleep(300);
        }
        return median(samples);
    } finally {
        await killForge(launched);
    }
}

export interface SearchTimings {
    readonly searchPopupMs: number;
    readonly searchFirstResultsMs: number;
    readonly searchCompleteMs: number;
}

/** Opens Find in Files in an already running app, searches `query` and closes the popup. */
export async function benchSearch(window: Page, query: string): Promise<SearchTimings> {
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const popupBefore = await measureCount(window, ForgeMeasure.SearchPopupOpen);
    const firstBefore = await measureCount(window, ForgeMeasure.SearchFirstResults);
    const completeBefore = await measureCount(window, ForgeMeasure.SearchComplete);
    await window.keyboard.press(`${modifier}+Shift+F`);
    const searchPopupMs = await nextMeasure(window, ForgeMeasure.SearchPopupOpen, popupBefore);
    const input = window.locator('#forge-find-popup .forge-find-input');
    await input.waitFor({ timeout: 10_000 });
    await input.fill(query);
    const searchFirstResultsMs = await nextMeasure(window, ForgeMeasure.SearchFirstResults, firstBefore);
    const searchCompleteMs = await nextMeasure(window, ForgeMeasure.SearchComplete, completeBefore, 60_000);
    // A broken ripgrep (e.g. a truncated native/rg) "completes" instantly with nothing found.
    const rows = await window.locator('#forge-find-popup .forge-find-row').count();
    await window.keyboard.press('Escape');
    if (rows === 0) {
        throw new Error(`Find in Files found nothing for '${query}': is ripgrep working (applications/electron/lib/backend/native/rg)?`);
    }
    return { searchPopupMs, searchFirstResultsMs, searchCompleteMs };
}

export interface TerminalTimings {
    /** Strip click on the pre-warmed first terminal → prompt visible (first show in the window). */
    readonly terminalFirstPromptMs?: number;
    /** Median of Alt+F12 → panel visible with focus in the terminal (warm widget). Budget 50 ms. */
    readonly terminalPanelOpenMs: number;
    /** Median of Alt+F12 (focus in the terminal) → panel hidden. Budget 50 ms. */
    readonly terminalPanelHideMs: number;
}

/**
 * Terminal panel in an already running app. DOM contract (packages/terminal TerminalDom): strip
 * buttons `#forge-terminal-strip .forge-terminal-strip-item`. The first click shows the first,
 * pre-warmed terminal; then Alt+F12 hides and shows the panel `times` times.
 */
export async function benchTerminal(window: Page, times = 3): Promise<TerminalTimings> {
    const item = window.locator('#forge-terminal-strip .forge-terminal-strip-item').first();
    await item.waitFor({ timeout: 30_000 });
    const promptBefore = await measureCount(window, ForgeMeasure.TerminalFirstPrompt);
    const openBefore = await measureCount(window, ForgeMeasure.TerminalPanelOpen);
    await item.click();
    await nextMeasure(window, ForgeMeasure.TerminalPanelOpen, openBefore);
    let terminalFirstPromptMs: number | undefined;
    try {
        terminalFirstPromptMs = await nextMeasure(window, ForgeMeasure.TerminalFirstPrompt, promptBefore, 15_000);
    } catch {
        terminalFirstPromptMs = undefined;
    }
    await sleep(500);
    const opens: number[] = [];
    const hides: number[] = [];
    for (let i = 0; i < times; i++) {
        const hideBefore = await measureCount(window, ForgeMeasure.TerminalPanelHide);
        await window.keyboard.press('Alt+F12');
        hides.push(await nextMeasure(window, ForgeMeasure.TerminalPanelHide, hideBefore));
        await sleep(300);
        const showBefore = await measureCount(window, ForgeMeasure.TerminalPanelOpen);
        await window.keyboard.press('Alt+F12');
        opens.push(await nextMeasure(window, ForgeMeasure.TerminalPanelOpen, showBefore));
        await sleep(300);
    }
    return { terminalFirstPromptMs, terminalPanelOpenMs: median(opens), terminalPanelHideMs: median(hides) };
}
