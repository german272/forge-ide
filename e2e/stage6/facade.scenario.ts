import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page, test } from '@playwright/test';
import { PLUGINS_DIR } from '@forge/perf';
import { git, openFile, Stage6Context } from './fixture.js';

/**
 * Stage 6, acceptance item 5: «Git-фасад для плагинов: GitLens работает (встроенный vscode.git выключен)».
 * The facade extension (plugins/vscode.git, built from packages/git/vscode-extension) serves the vscode.git API
 * from Forge's git model; GitLens (plugins/eamodio.gitlens) finds it via extensions.getExtension('vscode.git').
 *   1. «Git Facade: Show Repositories» (palette) reports the project's repository, and that a plugin (GitLens, the
 *      only consumer here) asked for the API (`getAPI calls: N`, N ≥ 1);
 *   2. GitLens works on top of it: its blame status bar item shows the author of the current line of a.ts, its
 *      palette command «GitLens: Toggle File Blame» is offered for the file (GitLens only offers it for files it
 *      can blame) and draws the blame annotations;
 *   3. no console errors or failed activations mention the facade.
 */

/** The app must load VS Code plugins for this scenario (the facade and GitLens). */
export const facadeNeedsPlugins = true;

const FACADE_PLUGIN = 'vscode.git';
const GITLENS_PLUGIN = 'eamodio.gitlens';

/**
 * Optional, for a faster launch than all built-in plugins: a temporary plugins folder with only the facade and
 * GitLens (symlinks into plugins/). Pass it as `launchOnFixture(fixture, { pluginsDir })`; remove it afterwards.
 */
export function createFacadePluginsDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-facade-plugins-'));
    for (const plugin of [FACADE_PLUGIN, GITLENS_PLUGIN]) {
        const target = path.join(PLUGINS_DIR, plugin);
        if (!fs.existsSync(target)) {
            throw new Error(`${target} is missing: run "yarn build" (facade) / "yarn" (GitLens) first`);
        }
        fs.symlinkSync(target, path.join(dir, plugin), 'dir');
    }
    return dir;
}

/** Palette command with bounded waits (fixture.runCommand waits forever for a row that never comes). */
async function tryCommand(page: Page, label: string, timeout: number): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    if (!await palette.isVisible()) {
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 2_000 });
    }
    const input = palette.locator('input').first();
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first();
    try {
        await row.waitFor({ timeout });
    } catch (error) {
        await page.keyboard.press('Escape');
        throw error;
    }
    await row.click();
    await expect(palette).toBeHidden({ timeout: 5_000 });
}

/** Text of the `::before` / `::after` decorations in the active editor (GitLens annotations are CSS content). */
function decorationTexts(page: Page): Promise<string> {
    return page.evaluate(() => {
        const texts: string[] = [];
        for (const element of Array.from(document.querySelectorAll('.monaco-editor .view-lines span'))) {
            for (const pseudo of ['::before', '::after']) {
                const content = getComputedStyle(element, pseudo).content;
                if (content && content !== 'none' && content !== 'normal' && content !== '""') {
                    texts.push(content);
                }
            }
        }
        return texts.join('\n');
    });
}

export async function facadeScenario(ctx: Stage6Context): Promise<void> {
    const { page, fixture } = ctx;
    const facadeErrors: string[] = [];
    const gitlensErrors: string[] = [];
    page.on('console', message => {
        if (message.type() !== 'error') {
            return;
        }
        const text = message.text();
        if (/vscode\.git|git facade|gitFacade/i.test(text)) {
            facadeErrors.push(text);
        } else if (/gitlens/i.test(text)) {
            gitlensErrors.push(text);
        }
    });

    // Line 1 of a.ts by another author (not the configured user, whom GitLens would call "You").
    const file = path.join(fixture.work, 'a.ts');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines[0] = 'export const line1 = 100;';
    fs.writeFileSync(file, lines.join('\n'));
    git(fixture.work, fixture.env, 'add', 'a.ts');
    git(fixture.work, { ...fixture.env, GIT_AUTHOR_NAME: 'Facade Author', GIT_AUTHOR_EMAIL: 'facade@forge.invalid' },
        'commit', '-q', '-m', 'facade blame line');

    // 1. The facade serves the repository, and GitLens asked for the API. Plugins load after the workbench, and
    //    GitLens activates on startup finished: retry until the palette has the command and the count is > 0.
    const facadeMessage = page.locator('.theia-notification-message', { hasText: /Git Facade: 1 repository: .*work \[main, 0 changes\].*getAPI calls: [1-9]/ });
    await expect(async () => {
        await tryCommand(page, 'Git Facade: Show Repositories', 5_000);
        await expect(facadeMessage.first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 180_000, intervals: [2_000] });

    // 2. GitLens on a.ts: the blame status bar item for the current line (line 1).
    await openFile(page, 'a.ts');
    const statusBar = page.locator('#theia-statusBar');
    await expect(async () => {
        // GitLens follows the cursor: nudge it so the item is (re)computed once GitLens has found the repository.
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowUp');
        await expect(statusBar).toContainText('Facade Author', { timeout: 3_000 });
    }).toPass({ timeout: 90_000, intervals: [1_000] });

    // «Toggle File Blame» is in the palette only for files GitLens can blame; it draws the commit per line.
    await expect(async () => {
        await tryCommand(page, 'GitLens: Toggle File Blame', 5_000);
        await expect.poll(() => decorationTexts(page), { timeout: 5_000 }).toContain('facade blame line');
    }).toPass({ timeout: 60_000, intervals: [1_000] });

    // 3. Nothing about the facade failed (GitLens' own errors under Theia are reported, not fatal).
    const failedActivation = page.locator('.theia-notification-message', { hasText: /vscode\.git|Forge facade/ }).filter({ hasText: /fail|error/i });
    await expect(failedActivation).toHaveCount(0);
    if (gitlensErrors.length > 0) {
        test.info().annotations.push({ type: 'gitlens console errors', description: gitlensErrors.slice(0, 20).join('\n---\n') });
    }
    expect(facadeErrors, facadeErrors.join('\n')).toEqual([]);
}
