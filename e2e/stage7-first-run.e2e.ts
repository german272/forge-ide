import { expect, Page, test } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FIRST_RUN_MARKER_FILE } from '@forge/core';
import { killForge, launchForge, LaunchedApp, waitForInteractive } from '@forge/perf';

/**
 * Stage 7: «Welcome to Forge IDE» on the first launch (packages/first-run). Picks VS Code + Forge Light, checks
 * that the choice is live (shortcuts, theme), persisted (settings, marker) and that the dialog never comes back.
 */

const DIALOG = '.forge-first-run-dialog';

function quickInput(window: Page) {
    return window.locator('.quick-input-widget');
}

async function token(window: Page, name: string): Promise<string> {
    return window.evaluate(variable =>
        getComputedStyle(document.documentElement).getPropertyValue(variable).trim().toLowerCase(), name);
}

/** Right after startup the first key press can land before keybindings are ready: retry. */
async function pressUntilQuickInput(window: Page, keys: string): Promise<void> {
    await expect(async () => {
        await window.keyboard.press(keys);
        await expect(quickInput(window)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
}

async function expectNoQuickInput(window: Page, press: () => Promise<void>): Promise<void> {
    await press();
    await window.waitForTimeout(500);
    await expect(quickInput(window)).toBeHidden();
}

test('first launch: choose VS Code + Forge Light, the choice is live, persisted and asked only once', async () => {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-first-run-e2e-'));
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-first-run-ws-'));
    fs.writeFileSync(path.join(workspace, 'README.md'), '# first run\n');
    const marker = path.join(profileDir, 'forge-home', FIRST_RUN_MARKER_FILE);
    let launched: LaunchedApp | undefined;
    try {
        launched = await launchForge({ workspace, plugins: false, profileDir, firstRun: true });
        let window = launched.window;
        await waitForInteractive(window);

        const dialog = window.locator(DIALOG);
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog).toContainText('Welcome to Forge IDE');
        // Defaults are preselected.
        await expect(dialog.locator('[data-keymap="webstorm"]')).toHaveAttribute('aria-checked', 'true');
        await expect(dialog.locator('[data-theme="forge-dark"]')).toHaveAttribute('aria-checked', 'true');
        await expect(dialog.locator('[data-keymap="vscode"] .forge-first-run-shortcut')).toHaveCount(3);
        expect(fs.existsSync(marker)).toBe(false);

        await dialog.locator('[data-keymap="vscode"]').click();
        await expect(dialog.locator('[data-keymap="vscode"]')).toHaveAttribute('aria-checked', 'true');
        // Live preview of the theme while the dialog is still open.
        await dialog.locator('[data-theme="forge-light"]').click();
        await expect.poll(() => token(window, '--forge-bg'), { timeout: 10_000 }).toBe('#ffffff');
        await expect(window.locator('body')).toHaveClass(/theia-light/);

        // For a look by hand: test-results/…/first-run-dialog.png
        await window.screenshot({ path: test.info().outputPath('first-run-dialog.png') });
        await dialog.locator('[data-action="start"]').click();
        await expect(dialog).toBeHidden();

        // Marker and user settings are written.
        await expect.poll(() => fs.existsSync(marker), { timeout: 10_000 }).toBe(true);
        const choice = JSON.parse(fs.readFileSync(marker, 'utf8')) as { keymap: string; theme: string; completedAt: number };
        expect(choice.keymap).toBe('vscode');
        expect(choice.theme).toBe('forge-light');
        expect(choice.completedAt).toBeGreaterThan(0);
        const settingsFile = path.join(profileDir, 'config', 'settings.json');
        await expect.poll(() => {
            const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
            return [settings['forge.keymap'], settings['workbench.colorTheme']];
        }, { timeout: 10_000 }).toEqual(['vscode', 'forge-light']);
        expect(await token(window, '--forge-bg')).toBe('#ffffff');

        // VS Code keymap is live: ⌘P (Quick Open) works...
        await pressUntilQuickInput(window, 'Meta+KeyP');
        await expect(quickInput(window).locator('input')).toHaveValue('');
        await window.keyboard.press('Escape');
        await expect(quickInput(window)).toBeHidden();
        // ...WebStorm's double Shift (Search Everywhere) and ⇧⌘A (Find Action) do nothing.
        await expectNoQuickInput(window, async () => {
            await window.keyboard.press('Shift');
            await window.keyboard.press('Shift');
        });
        await expectNoQuickInput(window, () => window.keyboard.press('Meta+Shift+KeyA'));

        // The command reopens the dialog with the current choice; Escape keeps everything.
        await expect(async () => {
            await window.keyboard.press('F1');
            await expect(quickInput(window)).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await window.keyboard.type('Choose Keymap and Theme', { delay: 10 });
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Choose Keymap and Theme' }).first().click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('[data-keymap="vscode"]')).toHaveAttribute('aria-checked', 'true');
        await expect(dialog.locator('[data-theme="forge-light"]')).toHaveAttribute('aria-checked', 'true');
        await dialog.locator('[data-theme="forge-dark"]').click();
        await expect.poll(() => token(window, '--forge-bg')).toBe('#141518');
        await window.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect.poll(() => token(window, '--forge-bg')).toBe('#ffffff');

        // Relaunch with the same profile: no dialog.
        await killForge(launched);
        launched = await launchForge({ workspace, plugins: false, profileDir, firstRun: true });
        window = launched.window;
        await waitForInteractive(window);
        await window.waitForTimeout(3_000);
        await expect(window.locator(DIALOG)).toHaveCount(0);
    } finally {
        if (launched) {
            await killForge(launched);
        }
        fs.rmSync(profileDir, { recursive: true, force: true });
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});

test('first launch: Escape keeps the defaults and writes the marker', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-first-run-ws-'));
    const launched = await launchForge({ workspace, plugins: false, firstRun: true });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        const dialog = window.locator(DIALOG);
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await dialog.locator('[data-theme="forge-light"]').click();
        await expect.poll(() => token(window, '--forge-bg')).toBe('#ffffff');
        await window.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect.poll(() => token(window, '--forge-bg')).toBe('#141518');
        const marker = path.join(launched.tempDir, 'forge-home', FIRST_RUN_MARKER_FILE);
        await expect.poll(() => fs.existsSync(marker), { timeout: 10_000 }).toBe(true);
        const choice = JSON.parse(fs.readFileSync(marker, 'utf8')) as { keymap: string; theme: string };
        expect([choice.keymap, choice.theme]).toEqual(['webstorm', 'forge-dark']);
    } finally {
        await killForge(launched);
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});
