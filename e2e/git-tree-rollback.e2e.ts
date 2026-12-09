import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Project tree → Git → Rollback… (packages/git, tree-rollback): a selected folder rolls back its changed
 * files and leaves unversioned ones. The Electron context menu is native, so the test runs the same
 * command through Find Action with the tree selection. Also ⌘D / Ctrl+D in the editor duplicates the line
 * (WebStorm keymap).
 */

const isMac = process.platform === 'darwin';
const MOD = isMac ? 'Meta' : 'Control';
const FIND_ACTION = isMac ? 'Meta+Shift+KeyA' : 'Control+Shift+KeyA';
const TREE = '#forge-project-tree';

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

const row = (page: Page, relativePath: string) => page.locator(`${TREE} [role=treeitem][data-path="${relativePath}"]`);

test.describe('git: rollback from the project tree, Cmd+D', () => {
    let launched: LaunchedApp | undefined;

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('folder rollback keeps unversioned files; Cmd+D duplicates the line', async () => {
        const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-tree-rollback-')));
        const globalConfig = path.join(home, 'gitconfig');
        fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
        const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
        const work = path.join(home, 'work');
        fs.mkdirSync(path.join(work, 'src'), { recursive: true });
        git(work, env, 'init', '-q');
        fs.writeFileSync(path.join(work, 'src', 'a.ts'), 'export const a = 1;\n');
        fs.writeFileSync(path.join(work, 'src', 'b.ts'), 'export const b = 1;\n');
        fs.writeFileSync(path.join(work, 'notes.md'), 'notes\n');
        git(work, env, 'add', '-A');
        git(work, env, 'commit', '-q', '-m', 'initial');
        fs.writeFileSync(path.join(work, 'src', 'a.ts'), 'export const a = 2;\n');
        fs.rmSync(path.join(work, 'src', 'b.ts'));
        fs.writeFileSync(path.join(work, 'src', 'scratch.ts'), 'scratch\n');
        fs.writeFileSync(path.join(work, 'notes.md'), 'notes, edited\n');

        launched = await launchForge({ workspace: work, plugins: false, env });
        const page = launched.window;
        await waitForInteractive(page);
        // The git status is in (the tree colours the changed file).
        await expect(row(page, 'notes.md')).toHaveClass(/forge-tree-git-modified/, { timeout: 30_000 });

        await row(page, 'src').click();
        await expect(async () => {
            await page.keyboard.press(FIND_ACTION);
            await expect(page.locator('.quick-input-widget')).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 30_000 });
        await page.keyboard.type('Rollback Selected Files', { delay: 10 });
        await expect(page.locator('.quick-input-list .monaco-list-row').first()).toContainText('Rollback Selected Files', { timeout: 10_000 });
        await page.keyboard.press('Enter');

        const dialog = page.locator('.dialogOverlay');
        await expect(dialog).toContainText('Roll back the changes of 2 files', { timeout: 10_000 });
        await expect(dialog).toContainText('src/a.ts');
        await expect(dialog).toContainText('src/b.ts');
        await dialog.locator('.theia-button.main').click();

        await expect.poll(() => git(work, env, 'status', '--porcelain'), { timeout: 15_000 }).toBe('M notes.md\n?? src/scratch.ts');
        expect(fs.readFileSync(path.join(work, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
        expect(fs.existsSync(path.join(work, 'src', 'b.ts'))).toBe(true);

        // Cmd+D / Ctrl+D in the editor: WebStorm's Duplicate Line.
        await row(page, 'notes.md').dblclick();
        await page.waitForSelector('.monaco-editor.focused', { timeout: 30_000 });
        await page.keyboard.press(`${MOD}+Home`);
        await page.keyboard.press(`${MOD}+KeyD`);
        await page.keyboard.press(`${MOD}+KeyS`);
        await expect.poll(() => fs.readFileSync(path.join(work, 'notes.md'), 'utf8'), { timeout: 10_000 }).toBe('notes, edited\nnotes, edited\n');
    });
});
