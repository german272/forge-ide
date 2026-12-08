import { expect, Page, test } from '@playwright/test';
import { killForge, launchForge, REPO_ROOT, waitForInteractive } from '@forge/perf';

const isMac = process.platform === 'darwin';
/** WebStorm "Go to File": Ctrl+Shift+N, on the JetBrains macOS keymap ⇧⌘O. */
const GO_TO_FILE = isMac ? 'Meta+Shift+KeyO' : 'Control+Shift+KeyN';
/** WebStorm "Find Action": Ctrl+Shift+A / ⇧⌘A. */
const FIND_ACTION = isMac ? 'Meta+Shift+KeyA' : 'Control+Shift+KeyA';

function quickInput(window: Page) {
    return window.locator('.quick-input-widget');
}

/** Right after startup the first key press can land before keybindings are ready: retry. */
async function pressUntilQuickInput(window: Page, press: () => Promise<void>): Promise<void> {
    await expect(async () => {
        await press();
        await expect(quickInput(window)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
}

async function closeQuickInput(window: Page): Promise<void> {
    await window.keyboard.press('Escape');
    await expect(quickInput(window)).toBeHidden();
}

test('WebStorm keymap: Go to File, Find Action and double Shift', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        await expect(window.locator('#theia-app-shell')).toBeVisible();

        await pressUntilQuickInput(window, () => window.keyboard.press(GO_TO_FILE));
        // Quick file open has no prefix, unlike the command palette.
        await expect(quickInput(window).locator('input')).toHaveValue('');
        await closeQuickInput(window);

        await pressUntilQuickInput(window, () => window.keyboard.press(FIND_ACTION));
        await expect(quickInput(window).locator('input')).toHaveValue(/^>/);
        await closeQuickInput(window);

        // Shift+letter twice must not count as a double Shift.
        await window.keyboard.press('Shift+KeyA');
        await window.keyboard.press('Shift+KeyA');
        await window.waitForTimeout(400);
        await expect(quickInput(window)).toBeHidden();

        // Shift Shift → Search Everywhere (Theia quick open until the Forge popup exists).
        await pressUntilQuickInput(window, async () => {
            await window.keyboard.press('Shift');
            await window.keyboard.press('Shift');
        });
        await closeQuickInput(window);

        // Two taps further apart than 300 ms do nothing.
        await window.keyboard.press('Shift');
        await window.waitForTimeout(500);
        await window.keyboard.press('Shift');
        await window.waitForTimeout(400);
        await expect(quickInput(window)).toBeHidden();
    } finally {
        await killForge(launched);
    }
});

test('forge.keymap = vscode turns the WebStorm overrides off', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false, settings: { 'forge.keymap': 'vscode' } });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        // VS Code's Quick Open still works...
        await pressUntilQuickInput(window, () => window.keyboard.press(isMac ? 'Meta+KeyP' : 'Control+KeyP'));
        await closeQuickInput(window);
        // ...but double Shift is a WebStorm-only gesture.
        await window.keyboard.press('Shift');
        await window.keyboard.press('Shift');
        await window.waitForTimeout(400);
        await expect(quickInput(window)).toBeHidden();
    } finally {
        await killForge(launched);
    }
});
