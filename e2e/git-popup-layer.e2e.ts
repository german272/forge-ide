import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * - The branches popup lies above the tool window header toolbars (Theia gives them z-index 1001): over a wide
 *   Project window its ⋮ / ≪ buttons used to show through the popup.
 * - Theia's stock Source Control view is replaced by the Commit tool window: "View: Toggle Source Control" (Find Action, ⇧⌘G)
 *   (scmView:toggle; plugins' workbench.view.scm goes the same way) opens Commit, never the stock view.
 */

const isMac = process.platform === 'darwin';
const FIND_ACTION = isMac ? 'Meta+Shift+KeyA' : 'Control+Shift+KeyA';

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

async function findAction(page: Page, text: string): Promise<void> {
    await expect(async () => {
        await page.keyboard.press(FIND_ACTION);
        await expect(page.locator('.quick-input-widget')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.type(text, { delay: 10 });
    await expect(page.locator('.quick-input-list .monaco-list-row').first()).toContainText(text, { timeout: 10_000 });
    await page.keyboard.press('Enter');
}

test.describe('git: popup layer, stock Source Control', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('branches popup covers the Project header; Source Control opens Commit', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-popup-layer-')));
        const globalConfig = path.join(home, 'gitconfig');
        fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
        const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
        const work = path.join(home, 'work');
        fs.mkdirSync(path.join(work, 'src'), { recursive: true });
        git(work, env, 'init', '-q');
        fs.writeFileSync(path.join(work, 'src', 'a.ts'), 'export const a = 1;\n');
        git(work, env, 'add', '-A');
        git(work, env, 'commit', '-q', '-m', 'initial');

        launched = await launchForge({ workspace: work, plugins: false, env });
        const page = launched.window;
        await waitForInteractive(page);
        const branch = page.locator('.forge-title-branch');
        await expect(branch).toContainText('main', { timeout: 30_000 });

        // Widen the Project window under the title bar's branch button.
        await expect(page.locator('#theia-left-content-panel .lm-TabBar-toolbar .item').first()).toBeVisible({ timeout: 15_000 });
        const handle = await page.evaluate(() => {
            const rect = document.querySelector('#theia-left-content-panel')!.nextElementSibling!.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + 300 };
        });
        await page.mouse.move(handle.x, handle.y);
        await page.mouse.down();
        // The popup opens under the button and is ~370 px wide: the header toolbar (right end of the window) ends
        // up under it.
        const button = (await branch.boundingBox())!;
        await page.mouse.move(button.x + 300, handle.y, { steps: 10 });
        await page.mouse.up();
        await expect.poll(() => page.evaluate(() => document.querySelector('#theia-left-content-panel')!.getBoundingClientRect().width))
            .toBeGreaterThan(button.x + 200);

        await branch.click();
        const popup = page.locator('.forge-branches-popup');
        await expect(popup).toBeVisible();
        const covered = await page.evaluate(() => {
            const box = document.querySelector('.forge-branches-popup')!.getBoundingClientRect();
            const items = [...document.querySelectorAll('#theia-left-content-panel .lm-TabBar-toolbar .item')];
            const under = items.map(item => item.getBoundingClientRect())
                .filter(r => r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top);
            return {
                under: under.length,
                onTop: under.every(r => !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.forge-branches-popup'))
            };
        });
        expect(covered.under, 'the popup overlaps the Project header toolbar').toBeGreaterThan(0);
        expect(covered.onTop, 'header toolbar buttons show through the branches popup').toBe(true);
        await page.keyboard.press('Escape');
        await expect(popup).toBeHidden();

        await findAction(page, 'View: Toggle Source Control');
        await expect(page.locator('#forge-commit-view')).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('#scm-view-container')).toHaveCount(0);
    });
});
