import { expect, test } from '@playwright/test';
import { killForge, launchForge, REPO_ROOT, waitForInteractive } from '@forge/perf';

// Needs network access to open-vsx.org. Installs into the throwaway profile only.
test('ESLint installs from Open VSX and registers its commands @openvsx', async () => {
    test.setTimeout(300_000);
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: true });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        // The Extensions view is closed on a fresh Forge profile: open it from the palette.
        await expect(async () => {
            await window.keyboard.press('F1');
            await expect(window.locator('.quick-input-widget')).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await window.keyboard.type('Show Installed Extensions', { delay: 10 });
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Show Installed Extensions' }).first().click();
        await window.locator('.theia-vsx-extensions-search-bar input').fill('ESLint');
        const card = window.locator('.theia-vsx-extension', { hasText: 'dbaeumer' })
            .or(window.locator('.theia-vsx-extension', { hasText: 'Microsoft' })).filter({ hasText: 'ESLint' }).first();
        await card.locator('button', { hasText: 'Install' }).click({ timeout: 60_000 });
        await expect(card.locator('button', { hasText: 'Uninstall' })).toBeVisible({ timeout: 180_000 });

        const palette = window.locator('.quick-input-widget');
        await expect(async () => {
            await window.keyboard.press('F1');
            await expect(palette).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await window.keyboard.type('ESLint: Show Output Channel', { delay: 10 });
        await expect(window.locator('.quick-input-list .monaco-list-row', { hasText: 'ESLint: Show Output Channel' }).first())
            .toBeVisible({ timeout: 60_000 });
    } finally {
        await killForge(launched);
    }
});
