import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { ForgeMeasure } from '@forge/core';
import { killForge, launchForge, waitForInteractive } from '@forge/perf';

const isMac = process.platform === 'darwin';
const mod = isMac ? 'Meta' : 'Control';
const FIND_IN_FILES = `${mod}+Shift+KeyF`;
const REPLACE_IN_FILES = `${mod}+Shift+KeyR`;

function createWorkspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-search-'));
    const write = (relative: string, content: string) => {
        fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
        fs.writeFileSync(path.join(root, relative), content);
    };
    write('a.txt', 'alpha\nneedle one\n');
    write('src/b.ts', 'const needle = 1;\n// needle again\n');
    write('src/c.ts', 'nothing here\n');
    // Excluded folder: never searched by default.
    write('node_modules/pkg/index.js', 'needle in node_modules\n');
    return root;
}

function read(root: string, relative: string): string {
    return fs.readFileSync(path.join(root, relative), 'utf8');
}

const popup = (window: Page) => window.locator('#forge-find-popup');

/** Right after startup the first key press can land before keybindings are ready: retry. */
async function openPopup(window: Page, keys: string): Promise<void> {
    await expect(async () => {
        await window.keyboard.press(keys);
        await expect(popup(window)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await expect(popup(window).locator('.forge-find-input')).toBeFocused();
    // One focus ring: the field around the input, not a second one on the input itself.
    expect(await popup(window).locator('.forge-find-input').evaluate(el => getComputedStyle(el).outlineStyle)).toBe('none');
}

async function latestMeasures(window: Page): Promise<Record<string, number | undefined>> {
    return window.evaluate(names => {
        const result: Record<string, number | undefined> = {};
        for (const name of names) {
            const entries = performance.getEntriesByName(name, 'measure');
            result[name] = entries.length > 0 ? Math.round(entries[entries.length - 1].duration * 10) / 10 : undefined;
        }
        return result;
    }, [ForgeMeasure.SearchPopupOpen, ForgeMeasure.SearchFirstResults, ForgeMeasure.SearchComplete]);
}

test('stage 2 search: Find in Files popup, Replace All with one undo, Find window', async () => {
    const workspace = createWorkspace();
    const launched = await launchForge({ workspace, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);

        // Theia's stock Search view has no stripe button.
        await expect(window.locator('#forge-stripe-button-search-view-container')).toHaveCount(0);

        // Cmd/Ctrl+Shift+F opens the popup; typing searches without Enter.
        await openPopup(window, FIND_IN_FILES);
        await window.keyboard.type('needle');
        const counter = popup(window).locator('.forge-find-counter');
        await expect(counter).toHaveText('3 matches in 2 files', { timeout: 15_000 });
        await expect(popup(window).locator('.forge-find-row')).toHaveCount(3);
        console.log('Find in Files measures (first open):', JSON.stringify(await latestMeasures(window)));

        // Enter opens the file at the selected match and closes the popup.
        await popup(window).locator('.forge-find-row', { hasText: 'needle one' }).click();
        await expect(popup(window).locator('.forge-find-row-selected')).toContainText('needle one');
        await expect(popup(window).locator('.forge-find-preview .monaco-editor')).toBeVisible();
        await window.keyboard.press('Enter');
        await expect(popup(window)).toBeHidden();
        await expect(window.locator('#theia-main-content-panel .lm-TabBar-tab.lm-mod-current, #theia-main-content-panel .p-TabBar-tab.p-mod-current'))
            .toContainText('a.txt');
        const editor = window.locator('#theia-main-content-panel .monaco-editor').first();
        await expect(editor).toBeVisible();
        await expect(editor.locator('.selected-text').first()).toBeAttached();

        // Esc closes; reopening is fast and selected text becomes the query.
        await openPopup(window, FIND_IN_FILES);
        await expect(popup(window).locator('.forge-find-input')).toHaveValue('needle');
        await window.keyboard.press('Escape');
        await expect(popup(window)).toBeHidden();

        // Replace in Files: Replace All over an open and a closed file, then one undo restores both.
        await openPopup(window, REPLACE_IN_FILES);
        await expect(popup(window).locator('.forge-find-input')).toHaveValue('needle');
        await expect(counter).toHaveText('3 matches in 2 files', { timeout: 15_000 });
        await popup(window).locator('.forge-find-replace-input').fill('pin');
        await popup(window).locator('.forge-find-replace-all').click();
        // src/b.ts is not open: Replace All asks first, with the file count.
        const dialog = window.locator('.dialogOverlay');
        await expect(dialog).toContainText('in 2 files');
        await dialog.locator('button', { hasText: 'Replace' }).click();
        await expect(popup(window)).toBeHidden();
        await expect.poll(() => read(workspace, 'a.txt')).toBe('alpha\npin one\n');
        await expect.poll(() => read(workspace, 'src/b.ts')).toBe('const pin = 1;\n// pin again\n');

        await editor.click();
        await window.keyboard.press(`${mod}+KeyZ`);
        await expect.poll(() => read(workspace, 'a.txt')).toBe('alpha\nneedle one\n');
        await expect.poll(() => read(workspace, 'src/b.ts')).toBe('const needle = 1;\n// needle again\n');

        // Ctrl/Cmd+Enter moves the results to the Find tool window, which gets its stripe button.
        await expect(window.locator('#forge-stripe-button-find')).toHaveCount(0);
        await openPopup(window, FIND_IN_FILES);
        await popup(window).locator('.forge-find-input').fill('needle');
        await expect(counter).toHaveText('3 matches in 2 files', { timeout: 15_000 });
        console.log('Find in Files measures (warm):', JSON.stringify(await latestMeasures(window)));
        await window.keyboard.press(`${mod}+Enter`);
        await expect(popup(window)).toBeHidden();
        const findWindow = window.locator('#forge-find-window');
        await expect(findWindow).toBeVisible();
        await expect(findWindow.locator('.forge-find-window-row-line')).toHaveCount(3);
        await expect(findWindow.locator('.forge-find-window-row-file')).toHaveCount(2);
        await expect(window.locator('#forge-stripe-button-find')).toBeVisible();

        const measures = await latestMeasures(window);
        console.log('Find in Files measures (latest):', JSON.stringify(measures));
        expect(measures[ForgeMeasure.SearchPopupOpen]).toBeDefined();
        expect(measures[ForgeMeasure.SearchFirstResults]).toBeDefined();
        expect(measures[ForgeMeasure.SearchComplete]).toBeDefined();
    } finally {
        await killForge(launched);
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
