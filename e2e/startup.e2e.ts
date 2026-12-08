import { expect, test } from '@playwright/test';
import { killForge, launchForge, REPO_ROOT, waitForInteractive } from '@forge/perf';

test('app starts, opens the workspace and shows the navigator', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        await expect(window.locator('#theia-app-shell')).toBeVisible();
        // The Forge layout opens the Project tool window by default on a fresh profile.
        await expect(window.locator('#forge-project-tree')).toBeVisible({ timeout: 30_000 });
        await expect(window.locator('#forge-project-tree [role=treeitem]').first()).toBeVisible();
    } finally {
        await killForge(launched);
    }
});

test('Forge: Show Startup Performance lists the recorded phases', async () => {
    const launched = await launchForge({ workspace: REPO_ROOT, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        const palette = window.locator('.quick-input-widget');
        // Right after startup the first key press can land before keybindings are ready: retry.
        await expect(async () => {
            await window.keyboard.press('F1');
            await expect(palette).toBeVisible({ timeout: 1_000 });
        }).toPass({ timeout: 30_000 });
        await window.keyboard.type('Show Startup Performance', { delay: 10 });
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Show Startup Performance' }).first().click();
        await expect(window.locator('.forge-startup-performance')).toContainText('forge:workspace-ready');
    } finally {
        await killForge(launched);
    }
});
