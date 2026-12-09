import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * WebStorm look of the diff (packages/git, diff-look): a changed block is blue on both sides with its
 * changed words brighter, an added block green, a deleted one grey; curved ribbons join the blocks across
 * the gap, and Monaco's red/green colours and hatched filler are gone.
 * FORGE_DIFF_SCREENSHOT=<file.png> saves a screenshot of the diff.
 */

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

test.describe('git: WebStorm diff look', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('changed, added and deleted blocks: colours and ribbons', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-diff-look-')));
        const globalConfig = path.join(home, 'gitconfig');
        fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
        const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
        const work = path.join(home, 'work');
        fs.mkdirSync(work);
        git(work, env, 'init', '-q');
        const lines = Array.from({ length: 30 }, (_, i) => `export const value${i + 1} = ${i + 1};`);
        const file = path.join(work, 'a.ts');
        fs.writeFileSync(file, `${lines.join('\n')}\n`);
        git(work, env, 'add', '-A');
        git(work, env, 'commit', '-q', '-m', 'initial');
        const changed = [...lines];
        changed[3] = 'export const value4 = 400;';
        changed.splice(10, 0, 'export const added1 = 1;', 'export const added2 = 2;');
        changed.splice(20, 3);
        fs.writeFileSync(file, `${changed.join('\n')}\n`);

        launched = await launchForge({ workspace: work, plugins: false, env });
        const page = launched.window;
        await waitForInteractive(page);
        if (!await page.locator('.forge-commit-view').isVisible()) {
            await page.keyboard.press(`${MOD}+0`);
        }
        const row = page.locator(`.forge-commit-row[data-path="${file}"]`);
        await expect(row).toBeVisible({ timeout: 30_000 });
        await row.dblclick();

        const diff = page.locator('.forge-diff-look .monaco-diff-editor.side-by-side');
        await expect(diff).toBeVisible({ timeout: 30_000 });
        const original = diff.locator('.editor.original');
        const modified = diff.locator('.editor.modified');
        await expect(original.locator('.view-overlays .forge-diff-modified')).toHaveCount(1, { timeout: 10_000 });
        await expect(original.locator('.view-overlays .forge-diff-deleted')).toHaveCount(3);
        await expect(original.locator('.view-overlays .forge-diff-word').first()).toBeVisible();
        await expect(modified.locator('.view-overlays .forge-diff-modified')).toHaveCount(1);
        await expect(modified.locator('.view-overlays .forge-diff-added')).toHaveCount(2);
        await expect(modified.locator('.view-overlays .forge-diff-word').first()).toBeVisible();

        const ribbons = diff.locator('.forge-diff-ribbons path');
        await expect(ribbons).toHaveCount(3);
        expect(await ribbons.evaluateAll(paths => paths.map(p => p.getAttribute('class')))).toEqual([
            'forge-diff-ribbon forge-diff-modified', 'forge-diff-ribbon forge-diff-added', 'forge-diff-ribbon forge-diff-deleted'
        ]);
        // Monaco's own diff colours are off: its line-insert decorations paint nothing.
        const insertBackground = await modified.locator('.view-overlays .line-insert').first()
            .evaluate(node => getComputedStyle(node).backgroundColor);
        expect(insertBackground).toBe('rgba(0, 0, 0, 0)');

        const screenshot = process.env.FORGE_DIFF_SCREENSHOT;
        if (screenshot) {
            await page.waitForTimeout(300);
            await page.screenshot({ path: screenshot });
        }

        // Unified: no ribbons (there is no gap); the old lines of a block are grey view zones, never red.
        await page.locator('[data-forge-diff-mode="unified"]').click();
        await expect(page.locator('.forge-diff-look .monaco-diff-editor.side-by-side')).toHaveCount(0);
        await expect(page.locator('.forge-diff-ribbons path')).toHaveCount(0);
        await expect(page.locator('.forge-diff-look .editor.modified .view-overlays .forge-diff-added')).toHaveCount(2);
        if (screenshot) {
            await page.waitForTimeout(300);
            await page.screenshot({ path: screenshot.replace(/\.png$/, '-unified.png') });
        }
        await page.locator('[data-forge-diff-mode="side-by-side"]').click();
    });
});
