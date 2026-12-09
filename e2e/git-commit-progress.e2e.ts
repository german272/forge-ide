import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Commit progress (packages/git, commit-progress): a slow pre-commit hook shows the strip above the message
 * with the step and its timer; Cancel kills the hook and commits nothing. After a successful commit the
 * message stays in the field for the next one.
 */

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

test.describe('git: commit progress', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('slow hook: progress strip, Cancel, then the message stays after a commit', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-commit-progress-')));
        const globalConfig = path.join(home, 'gitconfig');
        fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
        const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
        const work = path.join(home, 'work');
        fs.mkdirSync(work);
        git(work, env, 'init', '-q');
        fs.writeFileSync(path.join(work, 'a.ts'), 'export const a = 1;\n');
        git(work, env, 'add', '-A');
        git(work, env, 'commit', '-q', '-m', 'initial');
        const hook = path.join(work, '.git', 'hooks', 'pre-commit');
        fs.writeFileSync(hook, '#!/bin/sh\nsleep 60 &\nwait\n', { mode: 0o755 });
        fs.appendFileSync(path.join(work, 'a.ts'), 'export const a2 = 2;\n');

        launched = await launchForge({ workspace: work, plugins: false, env });
        const page = launched.window;
        await waitForInteractive(page);
        if (!await page.locator('.forge-commit-view').isVisible()) {
            await page.keyboard.press(`${MOD}+0`);
        }
        await expect(page.locator('.forge-commit-view')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator(`.forge-commit-row[data-path="${path.join(work, 'a.ts')}"]`)).toBeVisible({ timeout: 30_000 });

        const field = page.locator('.forge-commit-message');
        await field.fill('feat: second constant');
        await page.locator('.forge-commit-button').click();

        const strip = page.locator('.forge-commit-progress');
        await expect(strip).toBeVisible({ timeout: 10_000 });
        await expect(strip.locator('.forge-commit-progress-step')).toHaveText('Running Git hooks and committing…');
        await expect(strip.locator('.forge-commit-progress-time')).toHaveText(/^[1-9]\d*s$/, { timeout: 5000 });
        await expect(page.locator('.forge-commit-button')).toBeDisabled();

        await strip.locator('.forge-commit-progress-cancel').click();
        await expect(strip).toBeHidden({ timeout: 10_000 });
        await expect(page.locator('.forge-commit-button')).toBeEnabled();
        expect(git(work, env, 'rev-list', '--count', 'HEAD')).toBe('1');
        expect(git(work, env, 'status', '--porcelain')).toBe('M a.ts');
        await expect(field).toHaveValue('feat: second constant');

        // Without the slow hook the commit goes through and the message stays in the field.
        fs.rmSync(hook);
        await page.locator('.forge-commit-button').click();
        await expect.poll(() => git(work, env, 'log', '-1', '--format=%s'), { timeout: 15_000 }).toBe('feat: second constant');
        await expect(strip).toBeHidden({ timeout: 10_000 });
        await expect(field).toHaveValue('feat: second constant');
    });
});
