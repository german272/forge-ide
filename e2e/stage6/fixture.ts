import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, Page } from '@playwright/test';
import { killForge, LaunchedApp, launchForge, waitForInteractive } from '@forge/perf';

/**
 * Shared helpers of the stage 6 e2e scenarios (e2e/stage6/*.scenario.ts, composed by e2e/stage6-git.e2e.ts).
 * Every scenario gets its own fixture (a clone of a bare remote with an isolated git config: no system
 * config, a throwaway global one) and its own app launch.
 */

export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

export interface GitFixture {
    readonly home: string;
    readonly env: Record<string, string>;
    readonly remote: string;
    /** The working copy opened as the project. */
    readonly work: string;
}

export interface Stage6Context {
    readonly page: Page;
    readonly fixture: GitFixture;
    readonly launched: LaunchedApp;
}

export function git(cwd: string, env: Record<string, string>, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}

/** Commit `files` (relative path → content) in `fixture.work` with `message`; returns the new commit id. */
export function commitFiles(fixture: GitFixture, files: Readonly<Record<string, string>>, message: string): string {
    for (const [file, content] of Object.entries(files)) {
        const absolute = path.join(fixture.work, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, content);
    }
    git(fixture.work, fixture.env, 'add', '-A');
    git(fixture.work, fixture.env, 'commit', '-q', '-m', message);
    return git(fixture.work, fixture.env, 'rev-parse', 'HEAD');
}

/** A bare remote and a clone with one pushed commit (a.ts, b.ts, c.ts on main). */
export function createFixture(): GitFixture {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-git6-')));
    const globalConfig = path.join(home, 'gitconfig');
    fs.writeFileSync(globalConfig, '[user]\n\tname = Forge E2E\n\temail = e2e@forge.invalid\n[init]\n\tdefaultBranch = main\n');
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
    const remote = path.join(home, 'remote.git');
    const work = path.join(home, 'work');
    git(home, env, 'init', '-q', '--bare', remote);
    git(home, env, 'clone', '-q', remote, work);
    const fixture = { home, env, remote, work };
    commitFiles(fixture, {
        'a.ts': Array.from({ length: 40 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n') + '\n',
        'b.ts': 'export const b = 1;\n',
        'c.ts': 'export const c = 1;\n'
    }, 'initial');
    git(work, env, 'push', '-q', '-u', 'origin', 'main');
    return fixture;
}

export function removeFixture(fixture: GitFixture): void {
    fs.rmSync(fixture.home, { recursive: true, force: true });
}

/** Launches Forge on the fixture (plugins off unless `plugins`), waits until the git model is up. */
export async function launchOnFixture(fixture: GitFixture, options: { plugins?: boolean; pluginsDir?: string } = {}): Promise<LaunchedApp> {
    const launched = await launchForge({ workspace: fixture.work, plugins: options.plugins ?? false, pluginsDir: options.pluginsDir, env: fixture.env });
    await waitForInteractive(launched.window);
    await launched.window.locator('.forge-title-branch').first().waitFor({ timeout: 30_000 });
    return launched;
}

export async function closeApp(launched: LaunchedApp | undefined): Promise<void> {
    if (launched) {
        await killForge(launched);
    }
}

/** Runs a command from the F1 palette by its label (Electron context menus are native: e2e uses the palette). */
export async function runCommand(page: Page, label: string): Promise<void> {
    const palette = page.locator('.quick-input-widget');
    await expect(async () => {
        await page.keyboard.press('F1');
        await expect(palette).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.type(label, { delay: 10 });
    await page.locator('.quick-input-list .monaco-list-row', { hasText: label }).first().click();
    await expect(palette).toBeHidden();
}

/** Opens a file with quick open (Cmd+P). */
export async function openFile(page: Page, name: string): Promise<void> {
    await page.keyboard.press(`${MOD}+P`);
    await page.keyboard.type(name, { delay: 20 });
    await page.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.monaco-editor.focused', { timeout: 30_000 });
}
