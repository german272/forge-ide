import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { ForgeMeasure } from '@forge/core';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Stage 5 acceptance (docs/spec.md «Этап 5. Git: основа»):
 *  1. GitService: queue, status (tree colour, blue dot on the project tab, status after save), fetch, askpass, Console;
 *  2. Commit tool window: checkboxes, changelists, partial commit (hunk checkbox in the diff), amend, Commit and Push;
 *  3. Diff side-by-side ↔ unified, change gutter with Rollback;
 *  4. branches popup (new branch, checkout), Push dialog, Pull (Update Project).
 * The app runs with an isolated git config (no system config, a throwaway global one) so no credential helper
 * stores the askpass test password.
 */

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const LINES = Array.from({ length: 40 }, (_, i) => `export const line${i + 1} = ${i + 1};`);

interface GitFixture {
    readonly home: string;
    readonly env: Record<string, string>;
    readonly remote: string;
    readonly work: string;
    readonly other: string;
}

function createFixture(): GitFixture {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-git-')));
    const globalConfig = path.join(home, 'gitconfig');
    fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
    const remote = path.join(home, 'remote.git');
    const work = path.join(home, 'work');
    const other = path.join(home, 'other');
    git(home, env, 'init', '-q', '--bare', remote);
    git(home, env, 'clone', '-q', remote, work);
    fs.writeFileSync(path.join(work, 'a.ts'), LINES.join('\n') + '\n');
    fs.writeFileSync(path.join(work, 'b.ts'), 'export const b = 1;\n');
    fs.writeFileSync(path.join(work, 'c.ts'), 'export const c = 1;\n');
    git(work, env, 'add', '-A');
    git(work, env, 'commit', '-q', '-m', 'initial');
    git(work, env, 'push', '-q', '-u', 'origin', 'main');
    git(home, env, 'clone', '-q', remote, other);
    return { home, env, remote, work, other };
}

function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

function replaceLine(file: string, line: number, text: string): void {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines[line - 1] = text;
    fs.writeFileSync(file, lines.join('\n'));
}

async function openFile(page: Page, name: string): Promise<void> {
    await page.keyboard.press(`${MOD}+P`);
    await page.keyboard.type(name, { delay: 20 });
    await page.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.monaco-editor.focused', { timeout: 30_000 });
}

async function openCommitWindow(page: Page): Promise<void> {
    if (!await page.locator('.forge-commit-view').isVisible()) {
        await page.keyboard.press(`${MOD}+0`);
    }
    await expect(page.locator('.forge-commit-view')).toBeVisible({ timeout: 30_000 });
}

function fileRow(page: Page, file: string) {
    return page.locator(`.forge-commit-row[data-path="${file}"]`);
}

async function setChecked(page: Page, file: string, checked: boolean): Promise<void> {
    const box = fileRow(page, file).locator('.forge-commit-checkbox');
    const wanted = checked ? 'true' : 'false';
    // A partly included file is 'mixed': a click may first go to 'true'.
    for (let i = 0; i < 3 && await box.getAttribute('aria-checked') !== wanted; i++) {
        await box.click();
        await page.waitForTimeout(100);
    }
    await expect(box).toHaveAttribute('aria-checked', checked ? 'true' : 'false');
}

async function commitWithMessage(page: Page, message: string, push = false): Promise<void> {
    const field = page.locator('.forge-commit-message');
    await field.fill(message);
    await page.locator(push ? '.forge-commit-push-button' : '.forge-commit-button').click();
}

test.describe.serial('stage 5: git', () => {
    let launched: LaunchedApp | undefined;
    let fixture: GitFixture;

    test.beforeAll(() => {
        fixture = createFixture();
    });

    test.afterEach(async () => {
        if (launched) {
            await killForge(launched);
            launched = undefined;
        }
    });

    test('status: tree colour, blue dot, branch button, status after save, Console', async () => {
        launched = await launchForge({ workspace: fixture.work, plugins: false, env: fixture.env });
        const page = launched.window;
        await waitForInteractive(page);
        await expect(page.locator('.forge-title-branch')).toContainText('main', { timeout: 30_000 });
        await expect(page.locator('.forge-project-tab .forge-project-dirty')).toHaveCount(0);

        // An external change: the watcher picks it up (debounce 300 ms) → tree colour + blue dot.
        fs.appendFileSync(path.join(fixture.work, 'b.ts'), 'export const b2 = 2;\n');
        await expect(page.locator('#forge-project-tree [role=treeitem][data-path="b.ts"]')).toHaveClass(/forge-tree-git-modified/, { timeout: 10_000 });
        await expect(page.locator('.forge-project-tab .forge-project-dirty')).toHaveCount(1, { timeout: 10_000 });

        // An untracked file is green.
        fs.writeFileSync(path.join(fixture.work, 'new.ts'), 'export const n = 1;\n');
        await expect(page.locator('#forge-project-tree [role=treeitem][data-path="new.ts"]')).toHaveClass(/forge-tree-git-added/, { timeout: 10_000 });

        // Save in the editor → GitStatusAfterSave measured within the budget.
        await openFile(page, 'c.ts');
        await page.keyboard.press(`${MOD}+End`);
        await page.keyboard.type('// edited\n');
        const before = await page.evaluate(n => performance.getEntriesByName(n, 'measure').length, ForgeMeasure.GitStatusAfterSave);
        await page.keyboard.press(`${MOD}+S`);
        await expect.poll(() => page.evaluate(n => performance.getEntriesByName(n, 'measure').length, ForgeMeasure.GitStatusAfterSave), { timeout: 10_000 })
            .toBeGreaterThan(before);
        const duration = await page.evaluate(n => {
            const entries = performance.getEntriesByName(n, 'measure');
            return entries[entries.length - 1].duration;
        }, ForgeMeasure.GitStatusAfterSave);
        expect(duration).toBeLessThan(300);
        await expect(page.locator('#forge-project-tree [role=treeitem][data-path="c.ts"]')).toHaveClass(/forge-tree-git-modified/);

        // The Git tool window (Alt+9 / ⌘9) shows the commands in its Console (since stage 6 the window opens on
        // the Log tab, as in WebStorm: switch to Console).
        await page.keyboard.press(`${MOD}+9`);
        await page.locator('.forge-git-tab[data-tab="console"]').click({ timeout: 30_000 });
        await expect(page.locator('.forge-git-console')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('.forge-git-console-entry').filter({ hasText: 'git status' }).first()).toBeVisible({ timeout: 10_000 });

        git(fixture.work, fixture.env, 'checkout', '-q', '--', '.');
        fs.rmSync(path.join(fixture.work, 'new.ts'));
    });

    test('commit window: checkboxes, partial commit from the diff, unified diff, amend, changelists, Commit and Push', async () => {
        const a = path.join(fixture.work, 'a.ts');
        const b = path.join(fixture.work, 'b.ts');
        replaceLine(a, 2, 'export const line2 = 200;');
        replaceLine(a, 35, 'export const line35 = 3500;');
        fs.appendFileSync(b, 'export const b3 = 3;\n');
        launched = await launchForge({ workspace: fixture.work, plugins: false, env: fixture.env });
        const page = launched.window;
        await waitForInteractive(page);
        await openCommitWindow(page);
        await expect(fileRow(page, a)).toBeVisible({ timeout: 30_000 });
        await expect(fileRow(page, b)).toBeVisible();
        await expect(page.locator('.forge-commit-row[data-changelist]').first()).toContainText('Changes');

        // b.ts stays out of the commit.
        await setChecked(page, b, false);

        // Double click → diff with a checkbox per hunk; exclude the second hunk of a.ts.
        await fileRow(page, a).dblclick();
        const hunks = page.locator('.forge-diff-hunk-checkbox');
        await expect(hunks).toHaveCount(2, { timeout: 30_000 });
        await hunks.nth(1).click();
        await expect(hunks.nth(1)).toHaveAttribute('aria-checked', 'false');
        await expect(fileRow(page, a).locator('.forge-commit-checkbox')).toHaveAttribute('aria-checked', 'mixed');

        // Side-by-side ↔ unified.
        await page.locator('[data-forge-diff-mode="unified"]').click();
        await expect(page.locator('.monaco-diff-editor.side-by-side')).toHaveCount(0);
        await page.locator('[data-forge-diff-mode="side-by-side"]').click();
        await expect(page.locator('.monaco-diff-editor.side-by-side')).toHaveCount(1);

        await openCommitWindow(page);
        await commitWithMessage(page, 'partial: line2 only');
        await expect.poll(() => git(fixture.work, fixture.env, 'log', '-1', '--format=%s'), { timeout: 15_000 }).toBe('partial: line2 only');
        const committed = git(fixture.work, fixture.env, 'show', 'HEAD', '--format=', '--unified=0');
        expect(committed).toContain('line2 = 200');
        expect(committed).not.toContain('line35 = 3500');
        expect(committed).not.toContain('b.ts');
        const left = git(fixture.work, fixture.env, 'diff', 'HEAD');
        expect(left).toContain('line35 = 3500');
        expect(left).toContain('b3 = 3');

        // Amend: the message of HEAD is replaced, no new commit.
        const count = git(fixture.work, fixture.env, 'rev-list', '--count', 'HEAD');
        await setChecked(page, a, false);
        await page.locator('.forge-commit-amend input').check();
        await expect(page.locator('.forge-commit-message')).toHaveValue(/partial: line2 only/, { timeout: 10_000 });
        await commitWithMessage(page, 'amended message');
        await expect.poll(() => git(fixture.work, fixture.env, 'log', '-1', '--format=%s'), { timeout: 15_000 }).toBe('amended message');
        expect(git(fixture.work, fixture.env, 'rev-list', '--count', 'HEAD')).toBe(count);
        if (await page.locator('.forge-commit-amend input').isChecked()) {
            await page.locator('.forge-commit-amend input').uncheck();
        }

        // Changelists: move b.ts into a new list from the context menu; persisted per project
        // (FORGE_HOME/projects/<id>/changelists.json).
        // The context menu is native in Electron (invisible to Playwright): run its command from the palette.
        await fileRow(page, b).locator('.forge-commit-row-name, span').last().click();
        await page.keyboard.press('F1');
        await expect(page.locator('.quick-input-widget')).toBeVisible();
        await page.keyboard.type('Move to Another Changelist', { delay: 10 });
        await page.locator('.quick-input-list .monaco-list-row', { hasText: 'Move to Another Changelist' }).first().click();
        await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'New Changelist' }).click();
        const nameInput = page.locator('.dialogBlock input');
        await expect(nameInput).toBeVisible();
        await nameInput.fill('Refactor');
        await page.keyboard.press('Enter');
        await expect(page.locator('.forge-commit-row[data-changelist]').filter({ hasText: 'Refactor' })).toBeVisible({ timeout: 10_000 });
        const forgeHome = path.join(launched.tempDir, 'forge-home', 'projects');
        const readLists = (): string => fs.existsSync(forgeHome) ? fs.readdirSync(forgeHome)
            .map(id => path.join(forgeHome, id, 'changelists.json')).filter(file => fs.existsSync(file))
            .map(file => fs.readFileSync(file, 'utf8')).join('\n') : '';
        await expect.poll(readLists, { timeout: 15_000 }).toContain('Refactor');
        expect(readLists()).toContain(b);

        // Commit and Push: commit everything, then the Push dialog pushes to the bare remote.
        await setChecked(page, a, true);
        await setChecked(page, b, true);
        await commitWithMessage(page, 'rest of the changes', true);
        const dialog = page.locator('.forge-push-dialog');
        await expect(dialog).toBeVisible({ timeout: 30_000 });
        await expect(dialog.locator('.forge-push-commit').first()).toBeVisible({ timeout: 15_000 });
        await dialog.locator('.forge-push-button').click();
        await expect.poll(() => git(fixture.remote, fixture.env, 'rev-parse', 'main'), { timeout: 30_000 })
            .toBe(git(fixture.work, fixture.env, 'rev-parse', 'HEAD'));
        expect(git(fixture.work, fixture.env, 'status', '--porcelain')).toBe('');
    });

    test('change gutter and Rollback', async () => {
        launched = await launchForge({ workspace: fixture.work, plugins: false, env: fixture.env });
        const page = launched.window;
        await waitForInteractive(page);
        await expect(page.locator('.forge-title-branch')).toContainText('main', { timeout: 30_000 });
        await openFile(page, 'a.ts');
        // Line 3 → modified.
        await page.keyboard.press(`${MOD}+Home`);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('End');
        await page.keyboard.type(' // changed');
        const bar = page.locator('.forge-gutter-modified').first();
        await expect(bar).toBeVisible({ timeout: 10_000 });
        await bar.click();
        const peek = page.locator('.forge-gutter-peek');
        await expect(peek).toBeVisible({ timeout: 10_000 });
        await expect(peek).toContainText('line3 = 3');
        await peek.locator('.forge-gutter-rollback').click();
        await expect(page.locator('.forge-gutter-modified')).toHaveCount(0, { timeout: 10_000 });
        await page.keyboard.press(`${MOD}+S`);
        expect(git(fixture.work, fixture.env, 'status', '--porcelain')).toBe('');
    });

    test('branches popup, Pull, Push dialog', async () => {
        launched = await launchForge({ workspace: fixture.work, plugins: false, env: fixture.env });
        const page = launched.window;
        await waitForInteractive(page);
        const button = page.locator('.forge-title-branch');
        await expect(button).toContainText('main', { timeout: 30_000 });

        // New branch from the popup → checked out.
        await button.click();
        const popup = page.locator('.forge-branches-popup');
        await expect(popup).toBeVisible();
        await popup.locator('.forge-branches-new-branch').click();
        const dialog = page.locator('.forge-git-new-branch-dialog');
        await expect(dialog).toBeVisible();
        await dialog.locator('input[type=text], input:not([type])').first().fill('feature/x');
        await dialog.locator('.theia-button.main').click();
        await expect(button).toContainText('feature/x', { timeout: 15_000 });
        expect(git(fixture.work, fixture.env, 'branch', '--show-current')).toBe('feature/x');

        // Checkout main back through the branch submenu.
        await button.click();
        await expect(popup).toBeVisible();
        await popup.locator('.forge-branch-row[data-branch="main"][data-type="local"]').click();
        await page.locator('.forge-branch-action[data-action="checkout"]').click();
        await expect(button).toContainText('main', { timeout: 15_000 });
        expect(git(fixture.work, fixture.env, 'branch', '--show-current')).toBe('main');

        // Someone else pushes; Fetch shows Pull ↓1; Update Project (Ctrl+T) pulls it.
        git(fixture.other, fixture.env, 'pull', '-q');
        fs.writeFileSync(path.join(fixture.other, 'remote.ts'), 'export const r = 1;\n');
        git(fixture.other, fixture.env, 'add', '-A');
        git(fixture.other, fixture.env, 'commit', '-q', '-m', 'from other');
        git(fixture.other, fixture.env, 'push', '-q');
        await button.click();
        await popup.locator('.forge-branches-fetch').click();
        await expect(popup.locator('.forge-branches-pull')).toContainText('1', { timeout: 30_000 });
        await page.keyboard.press('Escape');
        await expect(button).toContainText('↓1', { timeout: 15_000 });
        await page.keyboard.press(`${MOD}+T`);
        await expect.poll(() => fs.existsSync(path.join(fixture.work, 'remote.ts')), { timeout: 30_000 }).toBe(true);

        // A local commit → Push dialog (Ctrl+Shift+K) lists it and pushes.
        fs.writeFileSync(path.join(fixture.work, 'local.ts'), 'export const l = 1;\n');
        git(fixture.work, fixture.env, 'add', '-A');
        git(fixture.work, fixture.env, 'commit', '-q', '-m', 'local commit');
        await page.keyboard.press(`${MOD}+Shift+K`);
        const push = page.locator('.forge-push-dialog');
        await expect(push).toBeVisible({ timeout: 30_000 });
        await expect(push.locator('.forge-push-commit')).toContainText(['local commit'], { timeout: 15_000 });
        await push.locator('.forge-push-button').click();
        await expect.poll(() => git(fixture.remote, fixture.env, 'rev-parse', 'main'), { timeout: 30_000 })
            .toBe(git(fixture.work, fixture.env, 'rev-parse', 'HEAD'));
    });

    test('askpass: credentials prompt for an HTTPS-style remote', async () => {
        const received: string[] = [];
        const server = http.createServer((request, response) => {
            const auth = request.headers.authorization;
            if (auth) {
                received.push(Buffer.from(auth.replace(/^Basic /, ''), 'base64').toString('utf8'));
            }
            // Always refuse: git then rejects (never stores) the credentials and the fetch fails cleanly.
            response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="forge-e2e"' });
            response.end();
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const port = (server.address() as { port: number }).port;
        git(fixture.work, fixture.env, 'remote', 'add', 'secure', `http://127.0.0.1:${port}/repo.git`);
        try {
            launched = await launchForge({ workspace: fixture.work, plugins: false, env: fixture.env });
            const page = launched.window;
            await waitForInteractive(page);
            const button = page.locator('.forge-title-branch');
            await expect(button).toContainText('main', { timeout: 30_000 });
            await button.click();
            await page.locator('.forge-branches-popup .forge-branches-fetch').click();

            const askpass = page.locator('.forge-askpass-dialog');
            await expect(askpass).toBeVisible({ timeout: 30_000 });
            await expect(askpass).toContainText(/Username/i);
            await askpass.locator('input').fill('forge-user');
            await askpass.locator('.forge-askpass-ok').click();
            await expect(askpass).toContainText(/Password/i, { timeout: 15_000 });
            await expect(askpass.locator('input')).toHaveAttribute('type', 'password');
            await askpass.locator('input').fill('forge-secret');
            await askpass.locator('.forge-askpass-ok').click();
            await expect.poll(() => received, { timeout: 30_000 }).toContain('forge-user:forge-secret');
        } finally {
            server.close();
            git(fixture.work, fixture.env, 'remote', 'remove', 'secure');
        }
    });
});
