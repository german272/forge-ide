import * as fs from 'fs';
import * as path from 'path';
import { expect, Page } from '@playwright/test';
import { MOD, Stage6Context, git, openFile, runCommand } from './fixture.js';

/** The Local History scenario runs without VS Code plugins. */
export const localHistoryNeedsPlugins = false;

/** All journal lines of the Local History store (FORGE_HOME is `<launch temp dir>/forge-home`, set by launchForge). */
function storeJournals(tempDir: string): string {
    const root = path.join(tempDir, 'forge-home', 'local-history', 'files');
    if (!fs.existsSync(root)) {
        return '';
    }
    return fs.readdirSync(root)
        .flatMap(bucket => fs.readdirSync(path.join(root, bucket)).map(name => path.join(root, bucket, name)))
        .filter(file => file.endsWith('.jsonl'))
        .map(file => fs.readFileSync(file, 'utf8'))
        .join('');
}

/** Revisions of `file` in the store (one journal line each). */
function storedRevisions(tempDir: string, file: string): number {
    return storeJournals(tempDir).split('\n').filter(line => line.includes(JSON.stringify(file))).length;
}

function historyView(page: Page, file: string) {
    return page.locator(`.forge-local-history-view[data-path="${file}"]`);
}

/**
 * Local History (stage 6, acceptance item 4), independent of Git:
 * 1. edit and save a.ts twice → Local History: Show History lists the content before the first edit and both
 *    saves; selecting the oldest revision shows a diff; Revert (confirmed) restores the original file
 *    through the open document;
 * 2. a modified tracked file, then a checkout through the branches popup → the file's history has a
 *    «Before Checkout» revision (checked in the view and in the store on disk under FORGE_HOME).
 */
export async function localHistoryScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture, launched } = ctx;
    const a = path.join(fixture.work, 'a.ts');
    const original = fs.readFileSync(a, 'utf8');

    // 1. Two saves.
    await openFile(page, 'a.ts');
    await page.keyboard.press(`${MOD}+End`);
    await page.keyboard.type('// first edit\n');
    await page.keyboard.press(`${MOD}+S`);
    await expect.poll(() => fs.readFileSync(a, 'utf8'), { timeout: 10_000 }).toContain('// first edit');
    // Saves of one file closer than SAVE_SNAPSHOT_DELAY_MS (200 ms) make one revision: let the first one land
    // (the original before the edit + the first save) before the second edit.
    await expect.poll(() => storedRevisions(launched.tempDir, a), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await page.keyboard.type('// second edit\n');
    await page.keyboard.press(`${MOD}+S`);
    await expect.poll(() => fs.readFileSync(a, 'utf8'), { timeout: 10_000 }).toContain('// second edit');

    await runCommand(page, 'Local History: Show History');
    const view = historyView(page, a);
    await expect(view).toBeVisible({ timeout: 30_000 });
    // Original (before the first edit), first save, second save; newest first.
    await expect.poll(async () => Number(await view.getAttribute('data-revisions')), { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
    const rows = view.locator('.forge-local-history-row');
    await expect(rows.first()).toHaveClass(/selected/);
    await expect(view.locator('.forge-local-history-diff .monaco-diff-editor')).toBeVisible({ timeout: 15_000 });

    // Select the oldest revision and revert to it.
    await rows.last().click();
    await expect(rows.last()).toHaveClass(/selected/);
    await view.locator('.forge-local-history-revert').click();
    const dialog = page.locator('.forge-local-history-revert-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('.theia-button.main').click();
    await expect.poll(() => fs.readFileSync(a, 'utf8'), { timeout: 15_000 }).toBe(original);
    // The revert itself is in the history: «Before Revert» keeps the replaced content.
    await expect(view.locator('.forge-local-history-row .forge-local-history-label', { hasText: 'Before Revert' }).first())
        .toBeVisible({ timeout: 15_000 });

    // 2. «Before Checkout»: modify a tracked file, check out another branch (same commit) in the app.
    git(fixture.work, fixture.env, 'branch', 'lh-other');
    const b = path.join(fixture.work, 'b.ts');
    fs.appendFileSync(b, 'export const unsaved = 2;\n');
    await expect(page.locator('#forge-project-tree [role=treeitem][data-path="b.ts"]')).toHaveClass(/forge-tree-git-modified/, { timeout: 15_000 });
    const branchButton = page.locator('.forge-title-branch');
    await branchButton.click();
    const popup = page.locator('.forge-branches-popup');
    await expect(popup).toBeVisible();
    await popup.locator('.forge-branch-row[data-branch="lh-other"][data-type="local"]').click({ timeout: 15_000 });
    await page.locator('.forge-branch-action[data-action="checkout"]').click();
    await expect(branchButton).toContainText('lh-other', { timeout: 15_000 });
    expect(git(fixture.work, fixture.env, 'branch', '--show-current')).toBe('lh-other');

    // On disk: the store under FORGE_HOME has a «Before Checkout» revision of b.ts.
    await expect.poll(() => storeJournals(launched.tempDir)
        .split('\n')
        .some(line => line.includes('"Before Checkout"') && line.includes(JSON.stringify(b))), { timeout: 10_000 }).toBe(true);

    // In the app: Show History of b.ts lists it. Opened from the project tree: after the branches popup the
    // quick-open shortcut may not reach the workbench, and the history view's diff editor already has focus.
    await page.locator('#forge-project-tree [role=treeitem][data-path="b.ts"]').dblclick();
    await expect(page.locator('.lm-TabBar-tab.lm-mod-current', { hasText: 'b.ts' }).first()).toBeVisible({ timeout: 15_000 });
    await runCommand(page, 'Local History: Show History');
    const viewB = historyView(page, b);
    await expect(viewB).toBeVisible({ timeout: 30_000 });
    await expect(viewB.locator('.forge-local-history-row[data-kind="before-operation"] .forge-local-history-label', { hasText: 'Before Checkout' }))
        .toBeVisible({ timeout: 15_000 });

    // Leave the fixture as it was.
    git(fixture.work, fixture.env, 'checkout', '-q', 'main');
    git(fixture.work, fixture.env, 'checkout', '-q', '--', '.');
}
