import * as fs from 'fs';
import * as path from 'path';
import { expect, Locator, Page } from '@playwright/test';
import { Stage6Context, commitFiles, git, runCommand } from './fixture.js';

/**
 * Stage 6 acceptance item 3 «Interactive rebase, cherry-pick, revert, reset» (+ continue / abort of an
 * operation in progress), driven through the F1 palette like a user without the native context menu:
 *  1. cherry-pick a commit of another branch (selected in the Log);
 *  2. revert it;
 *  3. reset soft, then hard (with the second confirmation);
 *  4. interactive rebase: reword the oldest commit, squash the two newer ones with a new message;
 *  5. a conflicting cherry-pick: the «Cherry-picking» status bar item appears, Abort removes it.
 *
 * Coordination assumptions (adapt here if the other modules differ):
 *  - the Log module («Git: Show Log») renders rows as `.forge-log-row[data-oid="<full oid>"]`, a click selects
 *    the commit (GitLogSelection), the Log reloads on ref changes and shows all branches by default;
 *  - the merge module may open its conflicts dialog by itself on conflicts: the scenario closes it with Escape.
 * Own DOM: `.forge-reset-dialog` (`label[data-mode]`, `.forge-reset-accept`), `.forge-reset-hard-confirm`,
 * `.forge-rebase-dialog` (`.forge-rebase-row[data-oid]` with `select.forge-rebase-row-action`,
 * `textarea.forge-rebase-message`, `.forge-rebase-start`), `.forge-rewrite-operation-status` (status bar),
 * `.forge-rewrite-abort-confirm`.
 */

export const rewriteNeedsPlugins = false;

const LABELS = {
    showLog: 'Show Log',
    cherryPick: 'Cherry-Pick',
    revert: 'Revert Commit',
    reset: 'Reset Current Branch to Here',
    rebase: 'Interactive Rebase from Here',
    abort: 'Abort Rebase/Merge/Cherry-Pick'
} as const;

/** The primary button of a Theia dialog. */
function acceptButton(dialog: Locator): Locator {
    return dialog.locator('.dialogControl .theia-button.main');
}

/** Selects a commit in the Log (reopening the Log if needed: refs changes reload it). */
async function selectInLog(page: Page, oid: string): Promise<void> {
    const row = page.locator(`.forge-log-row[data-oid="${oid}"]`).first();
    await expect(async () => {
        if (!await row.isVisible()) {
            await runCommand(page, LABELS.showLog);
        }
        await expect(row).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await row.click();
}

/** Closes modal dialogs opened by other modules (the conflicts dialog), so the palette is reachable. */
async function closeForeignDialogs(page: Page): Promise<void> {
    for (let i = 0; i < 3 && await page.locator('.dialogOverlay').first().isVisible().catch(() => false); i++) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
    }
}

export async function rewriteScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    const work = fixture.work;
    const run = (...args: string[]): string => git(work, fixture.env, ...args);
    const head = (): string => run('rev-parse', 'HEAD');
    const subject = (rev = 'HEAD'): string => run('log', '-1', '--format=%s', rev);
    const porcelain = (): string => run('status', '--porcelain');

    // Git state: a feature branch with one commit, main moved on (the app picks it up through its watcher).
    run('checkout', '-q', '-b', 'feature');
    const featureOid = commitFiles(fixture, { 'd.ts': 'export const d = 1;\n' }, 'feature: add d');
    const conflictOid = commitFiles(fixture, { 'b.ts': 'export const b = 3;\n' }, 'feature: change b');
    run('checkout', '-q', 'main');
    commitFiles(fixture, { 'b.ts': 'export const b = 2;\n' }, 'main: change b');

    await runCommand(page, LABELS.showLog);

    // 1. Cherry-pick the feature commit onto main.
    await selectInLog(page, featureOid);
    await runCommand(page, LABELS.cherryPick);
    await expect.poll(() => subject(), { timeout: 30_000 }).toBe('feature: add d');
    const pickedOid = head();
    expect(pickedOid).not.toBe(featureOid);
    expect(fs.existsSync(path.join(work, 'd.ts'))).toBe(true);

    // 2. Revert the picked commit.
    await selectInLog(page, pickedOid);
    await runCommand(page, LABELS.revert);
    await expect.poll(() => subject(), { timeout: 30_000 }).toBe('Revert "feature: add d"');
    expect(fs.existsSync(path.join(work, 'd.ts'))).toBe(false);

    // 3a. Soft reset to the picked commit: the revert's deletion stays staged.
    await selectInLog(page, pickedOid);
    await runCommand(page, LABELS.reset);
    const resetDialog = page.locator('.forge-reset-dialog');
    await expect(resetDialog).toBeVisible();
    await resetDialog.locator('label[data-mode="soft"]').click();
    await resetDialog.locator('.forge-reset-accept').click();
    await expect.poll(() => head(), { timeout: 30_000 }).toBe(pickedOid);
    expect(porcelain()).toBe('D  d.ts');

    // 3b. Hard reset to the same commit: asks again, then the staged deletion is gone.
    await selectInLog(page, pickedOid);
    await runCommand(page, LABELS.reset);
    await expect(resetDialog).toBeVisible();
    await resetDialog.locator('label[data-mode="hard"]').click();
    await resetDialog.locator('.forge-reset-accept').click();
    const hardConfirm = page.locator('.forge-reset-hard-confirm');
    await expect(hardConfirm).toBeVisible();
    await acceptButton(hardConfirm).click();
    await expect.poll(() => porcelain(), { timeout: 30_000 }).toBe('');
    expect(fs.existsSync(path.join(work, 'd.ts'))).toBe(true);

    // 4. Interactive rebase: reword «one», squash «three» into «two» with a new message.
    const one = commitFiles(fixture, { 'e1.ts': 'export const e1 = 1;\n' }, 'rebase: one');
    const two = commitFiles(fixture, { 'e2.ts': 'export const e2 = 2;\n' }, 'rebase: two');
    const three = commitFiles(fixture, { 'e3.ts': 'export const e3 = 3;\n' }, 'rebase: three');
    const countBefore = Number(run('rev-list', '--count', 'HEAD'));
    await selectInLog(page, one);
    await runCommand(page, LABELS.rebase);
    const rebaseDialog = page.locator('.forge-rebase-dialog');
    await expect(rebaseDialog).toBeVisible();
    // Oldest first: one, two, three.
    await expect(rebaseDialog.locator('.forge-rebase-row')).toHaveCount(3);
    const message = rebaseDialog.locator('textarea.forge-rebase-message');
    await rebaseDialog.locator(`.forge-rebase-row[data-oid="${one}"] select.forge-rebase-row-action`).selectOption('reword');
    await expect(message).toHaveAttribute('data-target', 'reword');
    await message.fill('rebase: one (reworded)');
    await rebaseDialog.locator(`.forge-rebase-row[data-oid="${three}"] select.forge-rebase-row-action`).selectOption('squash');
    await expect(message).toHaveAttribute('data-target', 'squash');
    await expect(message).toHaveValue('rebase: two\n\nrebase: three');
    await message.fill('rebase: two + three');
    await expect(rebaseDialog.locator(`.forge-rebase-row[data-oid="${two}"]`)).toHaveAttribute('data-action', 'pick');
    await rebaseDialog.locator('.forge-rebase-start').click();
    await expect(rebaseDialog).toBeHidden();
    await expect.poll(() => run('log', '-2', '--format=%s'), { timeout: 30_000 }).toBe('rebase: two + three\nrebase: one (reworded)');
    expect(Number(run('rev-list', '--count', 'HEAD'))).toBe(countBefore - 1);
    expect(subject('HEAD~2')).toBe('feature: add d');
    for (const file of ['e1.ts', 'e2.ts', 'e3.ts']) {
        expect(fs.existsSync(path.join(work, file))).toBe(true);
    }
    expect(porcelain()).toBe('');

    // 5. A conflicting cherry-pick stops; the status bar shows it; Abort restores HEAD.
    const beforeConflict = head();
    await selectInLog(page, conflictOid);
    await runCommand(page, LABELS.cherryPick);
    const operationItem = page.locator('.forge-rewrite-operation-status');
    await expect(operationItem).toBeVisible({ timeout: 30_000 });
    await expect(operationItem).toContainText('Cherry-picking');
    await closeForeignDialogs(page);
    await runCommand(page, LABELS.abort);
    const abortConfirm = page.locator('.forge-rewrite-abort-confirm');
    await expect(abortConfirm).toBeVisible();
    await acceptButton(abortConfirm).click();
    await expect(operationItem).toBeHidden({ timeout: 30_000 });
    expect(head()).toBe(beforeConflict);
    expect(porcelain()).toBe('');
}
