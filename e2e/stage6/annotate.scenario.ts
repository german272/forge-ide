import * as fs from 'fs';
import * as path from 'path';
import { expect } from '@playwright/test';
import { GitFixture, Stage6Context, git, openFile, runCommand } from './fixture.js';

/** The annotate scenario runs without VS Code plugins. */
export const annotateNeedsPlugins = false;

const FILE = 'history.ts';

/** Commits `content` as `history.ts` with the given author (GIT_AUTHOR_NAME per commit). */
function commitAs(fixture: GitFixture, author: string, content: string, message: string): void {
    fs.writeFileSync(path.join(fixture.work, FILE), content);
    git(fixture.work, fixture.env, 'add', FILE);
    git(fixture.work, { ...fixture.env, GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: `${author.toLowerCase()}@forge.invalid` }, 'commit', '-q', '-m', message);
}

/**
 * Annotate and File History (stage 6, acceptance item 4): a file with three commits by three authors;
 * Annotate with Git Blame shows the authors in the line number gutter; Show History for File lists the
 * three commits in the «History» tab of the Git tool window; double click opens the diff of a revision.
 */
export async function annotateScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    commitAs(fixture, 'Alice', 'export const one = 1;\nexport const two = 2;\nexport const three = 3;\n', 'add history.ts');
    commitAs(fixture, 'Bob', 'export const one = 1;\nexport const two = 22;\nexport const three = 3;\n', 'change two');
    commitAs(fixture, 'Carol', 'export const one = 1;\nexport const two = 22;\nexport const three = 3;\nexport const four = 4;\n', 'add four');

    await openFile(page, FILE);

    // Annotate: the authors appear in front of the line numbers.
    await runCommand(page, 'Annotate with Git Blame');
    const editor = page.locator('.forge-annotate-on').first();
    await expect(editor).toBeVisible({ timeout: 15_000 });
    const authors = editor.locator('.forge-annotate-author');
    for (const author of ['Alice', 'Bob', 'Carol']) {
        await expect(authors.filter({ hasText: author }).first()).toBeVisible({ timeout: 15_000 });
    }
    // Line 1 (Alice), 2 (Bob), 3 (Alice again: a new block), 4 (Carol).
    await expect(authors).toHaveCount(4);
    await expect(editor.locator('.line-numbers.forge-annotate-line').first()).toBeVisible();

    // File History: three commits, newest first.
    await runCommand(page, 'Show History for File');
    const history = page.locator('.forge-file-history');
    await expect(history).toBeVisible({ timeout: 15_000 });
    await expect(history.locator('.forge-file-history-title')).toHaveText(`History: ${FILE}`);
    const rows = history.locator('.forge-file-history-row');
    await expect(rows).toHaveCount(3, { timeout: 15_000 });
    await expect(rows.locator('.forge-file-history-author')).toHaveText(['Carol', 'Bob', 'Alice']);
    await expect(rows.locator('.forge-file-history-subject')).toHaveText(['add four', 'change two', 'add history.ts']);

    // Double click: the diff of that revision with its parent.
    await rows.nth(1).dblclick();
    await expect(page.locator('.lm-TabBar-tab', { hasText: `${FILE} (` }).first()).toBeVisible({ timeout: 15_000 });

    // Toggle off (the command acts on the last active file editor).
    await openFile(page, FILE);
    await runCommand(page, 'Annotate with Git Blame');
    await expect(page.locator('.forge-annotate-on')).toHaveCount(0, { timeout: 10_000 });
}
