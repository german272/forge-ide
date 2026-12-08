import * as fs from 'fs';
import * as path from 'path';
import { expect, Page } from '@playwright/test';
import { git, runCommand, Stage6Context } from './fixture.js';

/** runCommand, but the row must match `pattern` (a plain label like «Stash Changes…» also matches «Unstash Changes…»). */
async function runExactCommand(page: Page, label: string, pattern: RegExp): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    await expect(async () => {
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: pattern }).first().click();
    await expect(palette).toBeHidden();
}

/** Stash / Shelf runs without VS Code plugins. */
export const stashNeedsPlugins = false;

/**
 * Stash and Shelf (spec «Shelve … и Stash (git stash). Обе вкладки — в Git tool window»):
 * modify files → Stash Changes… (palette) → clean tree, the Stash tab lists it → Unstash Changes… with
 * «Pop stash» → the changes are back; Shelve Changes… → clean tree, the Shelf tab lists it → Unshelve… →
 * the changes are back and the emptied shelf is gone.
 */
export async function stashScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    const status = () => git(fixture.work, fixture.env, 'status', '--porcelain');
    const read = (file: string) => fs.readFileSync(path.join(fixture.work, file), 'utf8');
    fs.writeFileSync(path.join(fixture.work, 'b.ts'), 'export const b = 2;\n');
    fs.writeFileSync(path.join(fixture.work, 'c.ts'), 'export const c = 2;\n');
    expect(status()).not.toBe('');

    // --- Stash Changes…
    await runExactCommand(page, 'Stash Changes…', /Git: Stash Changes…/);
    const stashDialog = page.locator('.forge-stash-dialog');
    await expect(stashDialog).toBeVisible({ timeout: 15_000 });
    await stashDialog.locator('[data-field="message"]').fill('e2e stash');
    await stashDialog.locator('.theia-button.main').click();
    await expect(stashDialog).toBeHidden();
    await expect.poll(status, { timeout: 15_000 }).toBe('');

    await runCommand(page, 'Show Stashes');
    const stashRows = page.locator('.forge-git-stash-entries .forge-stash-row');
    await expect(stashRows).toHaveCount(1, { timeout: 15_000 });
    await expect(stashRows.first()).toContainText('e2e stash');
    // The files of the selected stash.
    await expect(page.locator('.forge-git-stash-files .forge-stash-row')).toHaveCount(2, { timeout: 15_000 });

    // --- Unstash Changes… (Pop)
    await runCommand(page, 'Unstash Changes…');
    const unstashDialog = page.locator('.forge-unstash-dialog');
    await expect(unstashDialog).toBeVisible({ timeout: 15_000 });
    await expect(unstashDialog.locator('.forge-stash-row')).toHaveCount(1);
    await unstashDialog.locator('[data-field="pop"]').check();
    await expect(unstashDialog.locator('.theia-button.main')).toHaveText('Pop Stash');
    await unstashDialog.locator('.theia-button.main').click();
    await expect(unstashDialog).toBeHidden();
    await expect.poll(() => read('b.ts'), { timeout: 15_000 }).toBe('export const b = 2;\n');
    expect(read('c.ts')).toBe('export const c = 2;\n');
    await expect(stashRows).toHaveCount(0, { timeout: 15_000 });

    // --- Shelve Changes… (the dialog lists the files once the status has them)
    const shelveDialog = page.locator('.forge-shelve-dialog');
    await expect(async () => {
        await runCommand(page, 'Shelve Changes…');
        await expect(shelveDialog).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
    await expect(shelveDialog.locator('.forge-stash-check-row')).toHaveCount(2);
    await shelveDialog.locator('[data-field="name"]').fill('e2e shelf');
    await shelveDialog.locator('.theia-button.main').click();
    await expect(shelveDialog).toBeHidden();
    await expect.poll(status, { timeout: 15_000 }).toBe('');

    await runCommand(page, 'Show Shelf');
    const shelfRows = page.locator('.forge-git-shelf-entries .forge-stash-row');
    await expect(shelfRows).toHaveCount(1, { timeout: 15_000 });
    await expect(shelfRows.first()).toContainText('e2e shelf');
    await expect(shelfRows.first()).toContainText('2 files');
    await shelfRows.first().click();

    // --- Unshelve…
    await runCommand(page, 'Unshelve…');
    const unshelveDialog = page.locator('.forge-unshelve-dialog');
    await expect(unshelveDialog).toBeVisible({ timeout: 15_000 });
    await expect(unshelveDialog.locator('.forge-stash-check-row')).toHaveCount(2);
    await unshelveDialog.locator('.theia-button.main').click();
    await expect(unshelveDialog).toBeHidden();
    await expect.poll(() => read('b.ts'), { timeout: 15_000 }).toBe('export const b = 2;\n');
    expect(read('c.ts')).toBe('export const c = 2;\n');
    await expect(shelfRows).toHaveCount(0, { timeout: 15_000 });
}
