import * as fs from 'fs';
import * as path from 'path';
import { expect } from '@playwright/test';
import { Stage6Context, commitFiles, git } from './fixture.js';

/**
 * Stage 6 acceptance item 2 «Трёхпанельный merge, диалог конфликтов»:
 *  1. main and feature change a.ts (one overlapping line + one non-conflicting change each) and b.ts;
 *  2. `git merge feature` from the test process stops with conflicts → the status watcher picks it up and
 *     the conflicts dialog opens by itself;
 *  3. Accept Theirs for b.ts;
 *  4. Merge… for a.ts: Apply All Non-Conflicting, the conflict from the left (yours), Apply;
 *  5. back in the dialog nothing is left: Continue → the merge commit exists with the expected content.
 * Own DOM: `.forge-merge-conflicts-dialog` (`[data-forge-merge-conflict-count]`, rows
 * `.forge-merge-conflicts-file[data-path]`, buttons `[data-forge-merge-action="accept-yours|accept-theirs|merge|continue"]`),
 * `.forge-merge[data-forge-merge-path]` (toolbar `[data-forge-merge-action="apply-all-nonconflicting|apply|…"]`,
 * `.forge-merge-counter[data-conflicts-left]`, gutter buttons `[data-forge-merge-apply="ours|theirs"][data-chunk-kind]`).
 */

export const mergeNeedsPlugins = false;

const line = (n: number, value?: string): string => `export const line${n} = ${value ?? String(n)};`;

/** a.ts of the fixture (40 lines) with some lines replaced. */
function aTs(changes: Readonly<Record<number, string>>): string {
    return Array.from({ length: 40 }, (_, i) => line(i + 1, changes[i + 1])).join('\n') + '\n';
}

export async function mergeScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    const work = fixture.work;
    const run = (...args: string[]): string => git(work, fixture.env, ...args);

    // 1. Diverging branches.
    run('checkout', '-q', '-b', 'feature');
    commitFiles(fixture, { 'a.ts': aTs({ 5: "'theirs'", 30: "'theirs thirty'" }), 'b.ts': 'export const b = "theirs";\n' }, 'feature: change a and b');
    run('checkout', '-q', 'main');
    commitFiles(fixture, { 'a.ts': aTs({ 5: "'ours'", 10: "'ours ten'" }), 'b.ts': 'export const b = "ours";\n' }, 'main: change a and b');

    // 2. Merge with conflicts outside of the app: the watcher sees the conflicts, the dialog opens.
    expect(() => run('merge', '--no-edit', 'feature')).toThrow();
    const dialog = page.locator('.forge-merge-conflicts-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    const rowA = dialog.locator('.forge-merge-conflicts-file[data-path="a.ts"]');
    const rowB = dialog.locator('.forge-merge-conflicts-file[data-path="b.ts"]');
    await expect(rowA).toBeVisible({ timeout: 15_000 });
    await expect(rowB).toBeVisible();
    await expect(dialog).toHaveAttribute('data-forge-merge-conflict-count', '2');
    await expect(dialog.locator('.forge-merge-conflicts-header')).toContainText('Yours (main)');
    await expect(dialog.locator('.forge-merge-conflicts-header')).toContainText('Theirs (feature)');

    // 3. Accept Theirs for b.ts.
    await rowB.click();
    await dialog.locator('[data-forge-merge-action="accept-theirs"]').click();
    await expect(rowB).toBeHidden({ timeout: 15_000 });
    await expect(dialog).toHaveAttribute('data-forge-merge-conflict-count', '1');
    expect(fs.readFileSync(path.join(work, 'b.ts'), 'utf8')).toBe('export const b = "theirs";\n');

    // 4. Merge… for a.ts in the three-pane editor.
    await rowA.click();
    await dialog.locator('[data-forge-merge-action="merge"]').click();
    await expect(dialog).toBeHidden();
    const merge = page.locator('.forge-merge[data-forge-merge-path="a.ts"]');
    await expect(merge).toBeVisible({ timeout: 30_000 });
    await expect(merge.locator('.forge-merge-pane-result .view-lines')).toContainText('line5 = 5', { timeout: 15_000 });
    const counter = merge.locator('.forge-merge-counter');
    await expect(counter).toHaveAttribute('data-conflicts-left', '1');
    await expect(counter).toHaveAttribute('data-changes-left', '2');

    await merge.locator('[data-forge-merge-action="apply-all-nonconflicting"]').click();
    await expect(counter).toHaveAttribute('data-changes-left', '0');
    await expect(counter).toHaveAttribute('data-conflicts-left', '1');

    const applyLeft = merge.locator('.forge-merge-gutter-ours [data-forge-merge-apply="ours"][data-chunk-kind="conflict"]');
    await expect(applyLeft).toBeVisible({ timeout: 10_000 });
    await applyLeft.click();
    await expect(counter).toHaveAttribute('data-conflicts-left', '0');
    await expect(merge.locator('.forge-merge-pane-result .view-lines')).toContainText("line5 = 'ours'");

    await merge.locator('[data-forge-merge-action="apply"]').click();
    await expect(merge).toBeHidden({ timeout: 15_000 });
    expect(fs.readFileSync(path.join(work, 'a.ts'), 'utf8')).toBe(aTs({ 5: "'ours'", 10: "'ours ten'", 30: "'theirs thirty'" }));

    // 5. Back in the dialog: everything is resolved → Continue commits the merge.
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toHaveAttribute('data-forge-merge-conflict-count', '0', { timeout: 15_000 });
    const continueButton = dialog.locator('[data-forge-merge-action="continue"]');
    await expect(continueButton).toBeVisible();
    await continueButton.click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => run('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, { timeout: 30_000 }).toBe(3);
    expect(run('status', '--porcelain')).toBe('');
    expect(run('show', 'HEAD:b.ts')).toBe('export const b = "theirs";');
    expect(run('show', 'HEAD:a.ts')).toBe(aTs({ 5: "'ours'", 10: "'ours ten'", 30: "'theirs thirty'" }).trimEnd());
}
