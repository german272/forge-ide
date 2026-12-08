import { expect } from '@playwright/test';
import { Stage6Context, commitFiles, git, runCommand } from './fixture.js';

/**
 * Stage 6 acceptance item 1 «Log с графом, фильтрами и действиями»:
 *  1. a branch with a commit merged back into main (plus a tag), then «Git: Show Log»;
 *  2. rows with the graph canvas, the merge row, ref labels (current branch, local, remote, tag);
 *  3. text filter, then cleared;
 *  4. a click selects a commit: the details panel lists its files;
 *  5. «Git: New Tag…» from the palette tags the selected commit; the Log reloads with the new label.
 * DOM: `.forge-git-log[data-state][data-count]`, rows `.forge-git-log-row[data-oid]` (+ `-selected`, `-merge`,
 * `-head`) with `canvas.forge-git-log-graph`, `.forge-git-log-subject`, `.forge-git-log-ref-{local|remote|tag}`
 * (`.forge-git-log-ref-head` for the current branch); `input.forge-git-log-search`; details
 * `.forge-git-log-details[data-oid]` with `.forge-git-log-file[data-path]`.
 */

export const logNeedsPlugins = false;

export async function logScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    const env = fixture.env;
    const work = fixture.work;

    // --- 1. History: main ← feature merge, a tag on main
    commitFiles(fixture, { 'main.ts': 'export const main = 1;\n' }, 'Main work');
    git(work, env, 'checkout', '-q', '-b', 'feature');
    const featureOid = commitFiles(fixture, { 'feature.ts': 'export const feature = 1;\n', 'b.ts': 'export const b = 2;\n' }, 'Feature work');
    git(work, env, 'checkout', '-q', 'main');
    const moreOid = commitFiles(fixture, { 'c.ts': 'export const c = 2;\n' }, 'More main work');
    git(work, env, 'tag', 'v0.1', moreOid);
    git(work, env, 'merge', '-q', '--no-ff', '-m', 'Merge feature into main', 'feature');
    const mergeOid = git(work, env, 'rev-parse', 'HEAD');

    await runCommand(page, 'Git: Show Log');
    const log = page.locator('.forge-git-log');
    await expect(log).toBeVisible({ timeout: 30_000 });
    const rows = log.locator('.forge-git-log-row[data-oid]');
    // The Log may have loaded before the last commits were seen: it reloads on the refs change.
    await expect(log.locator(`.forge-git-log-row[data-oid="${mergeOid}"]`)).toBeVisible({ timeout: 30_000 });
    await expect(rows).toHaveCount(5);

    // --- 2. Graph, merge row, ref labels
    const mergeRow = log.locator(`.forge-git-log-row[data-oid="${mergeOid}"]`);
    await expect(rows.first()).toHaveAttribute('data-oid', mergeOid);
    await expect(mergeRow).toHaveClass(/forge-git-log-row-merge/);
    await expect(mergeRow).toHaveClass(/forge-git-log-row-head/);
    await expect(mergeRow.locator('.forge-git-log-subject')).toHaveText('Merge feature into main');
    await expect(mergeRow.locator('.forge-git-log-ref-local.forge-git-log-ref-head')).toHaveText('main');
    await expect(log.locator(`.forge-git-log-row[data-oid="${featureOid}"] .forge-git-log-ref-local`)).toHaveText('feature');
    await expect(log.locator(`.forge-git-log-row[data-oid="${moreOid}"] .forge-git-log-ref-tag`)).toHaveText('v0.1');
    await expect(log.locator('.forge-git-log-ref-remote', { hasText: 'origin/main' })).toHaveCount(1);
    await expect(log.locator('canvas.forge-git-log-graph')).toHaveCount(5);
    // Two lanes (the merge): the graph column is wider than one lane, and the merge row's canvas has paint.
    const graph = await mergeRow.locator('canvas.forge-git-log-graph').evaluate((canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext('2d');
        const pixels = ctx ? ctx.getImageData(0, 0, canvas.width, canvas.height).data : new Uint8ClampedArray();
        let painted = 0;
        for (let i = 3; i < pixels.length; i += 4) {
            if (pixels[i] > 0) {
                painted++;
            }
        }
        return { width: canvas.clientWidth, height: canvas.clientHeight, painted };
    });
    expect(graph.width).toBeGreaterThan(graph.height);
    expect(graph.painted).toBeGreaterThan(0);

    // --- 3. Text filter
    const search = log.locator('input.forge-git-log-search');
    await search.fill('feature work');
    await search.press('Enter');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('.forge-git-log-subject')).toHaveText('Feature work');
    await search.fill('');
    await search.press('Enter');
    await expect(rows).toHaveCount(5);

    // --- 4. Select a commit → details
    const featureRow = log.locator(`.forge-git-log-row[data-oid="${featureOid}"]`);
    await featureRow.locator('.forge-git-log-subject').click();
    await expect(featureRow).toHaveClass(/forge-git-log-row-selected/);
    const details = log.locator(`.forge-git-log-details[data-oid="${featureOid}"]`);
    await expect(details).toBeVisible({ timeout: 15_000 });
    await expect(details.locator('.forge-git-log-file[data-path="feature.ts"]')).toBeVisible();
    await expect(details.locator('.forge-git-log-file[data-path="b.ts"]')).toBeVisible();
    await expect(details.locator('.forge-git-log-details-message')).toHaveText('Feature work');
    await expect(details.locator('.forge-git-log-details-refs')).toContainText('feature', { timeout: 15_000 });

    // --- 5. New Tag… from the palette (acts on the selected commit)
    await runCommand(page, 'Git: New Tag…');
    const nameInput = page.locator('.dialogBlock input');
    await expect(nameInput).toBeVisible();
    await nameInput.fill('e2e-tag');
    await page.keyboard.press('Enter');
    await expect.poll(() => git(work, env, 'tag', '--points-at', featureOid), { timeout: 15_000 }).toContain('e2e-tag');
    await expect(featureRow.locator('.forge-git-log-ref-tag', { hasText: 'e2e-tag' })).toBeVisible({ timeout: 15_000 });
    // The selection survived the reload.
    await expect(featureRow).toHaveClass(/forge-git-log-row-selected/);
}
