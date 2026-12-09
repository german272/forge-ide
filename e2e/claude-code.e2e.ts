import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Claude Code (the official VS Code extension, Anthropic.claude-code) runs in Forge: it activates, its
 * commands are there and its chat view opens. FORGE_CLAUDE_PLUGINS=<dir> loads the extension from a
 * folder instead of the built-in plugins/; FORGE_CLAUDE_SCREENSHOT=<file.png> saves a screenshot.
 * Nothing is sent to Claude.
 */

const FIND_ACTION = process.platform === 'darwin' ? 'Meta+Shift+KeyA' : 'Control+Shift+KeyA';

test.describe('Claude Code extension', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('activates and opens its chat', async () => {
        const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-claude-')));
        fs.writeFileSync(path.join(work, 'a.ts'), 'export const a = 1;\n');
        const pluginsDir = process.env.FORGE_CLAUDE_PLUGINS;
        launched = await launchForge({ workspace: work, plugins: !pluginsDir, pluginsDir });
        const page = launched.window;
        await waitForInteractive(page);

        await expect(async () => {
            await page.keyboard.press(FIND_ACTION);
            await expect(page.locator('.quick-input-widget')).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 60_000 });
        await page.keyboard.type('Claude Code: Open', { delay: 10 });
        const rows = page.locator('.quick-input-list .monaco-list-row');
        await expect(rows.first()).toContainText('Claude Code', { timeout: 60_000 });
        const screenshot = process.env.FORGE_CLAUDE_SCREENSHOT;
        if (screenshot) {
            await page.screenshot({ path: screenshot.replace(/\.png$/, '-commands.png') });
        }
        await page.keyboard.press('Enter');

        // The chat is a webview (an iframe) in the editor area or a side view.
        await expect(page.locator('iframe.webview')).not.toHaveCount(0, { timeout: 60_000 });
        if (screenshot) {
            await page.waitForTimeout(5000);
            await page.screenshot({ path: screenshot });
        }
    });
});
