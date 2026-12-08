import { expect, Page, test } from '@playwright/test';
import { killForge, launchForge, REPO_ROOT, waitForInteractive } from '@forge/perf';

/** Resolved value of a CSS custom property on <html>, lower-cased. */
async function token(window: Page, name: string): Promise<string> {
    return window.evaluate(variable =>
        getComputedStyle(document.documentElement).getPropertyValue(variable).trim().toLowerCase(), name);
}

async function runCommand(window: Page, label: string): Promise<void> {
    const palette = window.locator('.quick-input-widget');
    // Right after startup the first key press can land before keybindings are ready: retry.
    await expect(async () => {
        await window.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await window.keyboard.type(label, { delay: 10 });
    await window.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click();
    await expect(palette).toBeHidden();
}

test('Forge: Toggle Dark/Light Theme switches themes and tokens without restart', async () => {
    const launched = await launchForge({
        workspace: REPO_ROOT,
        plugins: false,
        settings: { 'workbench.colorTheme': 'forge-dark' }
    });
    try {
        const { window } = launched;
        await waitForInteractive(window);

        // Forge Dark is registered asynchronously after startup; wait until its tokens are applied.
        await expect.poll(() => token(window, '--forge-bg'), { timeout: 30_000 }).toBe('#141518');
        expect(await token(window, '--forge-bg-panel')).toBe('#1c1d20');
        expect(await token(window, '--forge-header-height')).toBe('40px');
        await expect(window.locator('body')).toHaveClass(/theia-dark/);

        await runCommand(window, 'Toggle Dark/Light Theme');
        await expect.poll(() => token(window, '--forge-bg')).toBe('#ffffff');
        expect(await token(window, '--forge-bg-panel')).toBe('#f7f8fa');
        expect(await token(window, '--forge-text-muted')).toBe('#6c707e');
        await expect(window.locator('body')).toHaveClass(/theia-light/);
        // Theia's own variables follow the same theme.
        expect(await token(window, '--theia-editor-background')).toBe('#ffffff');

        await runCommand(window, 'Toggle Dark/Light Theme');
        await expect.poll(() => token(window, '--forge-bg')).toBe('#141518');
    } finally {
        await killForge(launched);
    }
});

test('Forge icons render as 16px masks painted with currentColor', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        const style = await window.evaluate(() => {
            const icon = document.createElement('span');
            icon.className = 'forge-icon forge-icon-terminal';
            icon.style.color = 'rgb(1, 2, 3)';
            document.body.appendChild(icon);
            const computed = getComputedStyle(icon);
            const result = { width: computed.width, height: computed.height, background: computed.backgroundColor, mask: computed.maskImage };
            icon.remove();
            return result;
        });
        expect(style.width).toBe('16px');
        expect(style.height).toBe('16px');
        expect(style.background).toBe('rgb(1, 2, 3)');
        expect(style.mask).toContain('data:image/svg+xml');
    } finally {
        await killForge(launched);
    }
});

test('a VS Code theme from a plugin drives the Forge tokens', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: true });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        const quickInput = window.locator('.quick-input-widget');
        await expect(async () => {
            await window.keyboard.press('F1');
            await expect(quickInput).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await window.keyboard.type('Color Theme', { delay: 10 });
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Color Theme' }).first().click();
        // "Dark Modern" comes from the bundled vscode.theme-defaults plugin (editor #1F1F1F, side bar #181818).
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Dark Modern' }).first().click({ timeout: 60_000 });
        await expect.poll(() => token(window, '--forge-bg'), { timeout: 30_000 }).toBe('#1f1f1f');
        await expect.poll(() => token(window, '--forge-bg-panel')).toBe('#181818');
    } finally {
        await killForge(launched);
    }
});
