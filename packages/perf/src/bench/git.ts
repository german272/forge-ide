import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Page } from '@playwright/test';
import { ForgeMeasure, ForgeMeasureName, median } from '@forge/core';
import { killForge, launchForge, waitForInteractive } from './launch.js';

/**
 * Stage 5 budget «Обновление Git-статуса после сохранения ≤ 300 мс»: edit a tracked file of a fixture
 * repository in the editor, save it (Cmd+S) and read the ForgeMeasure.GitStatusAfterSave that packages/git
 * records when the new status of that file is applied and painted. The undo + save back is measured too.
 */

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const GIT_FIXTURE_FILES = 5_000;
const GIT_FIXTURE_TARGET = 'src/module-000/file-0000.ts';

function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
}

/** A committed repository with 5 000 files in 50 folders, created once and reused (the working tree is reset). */
export function ensureGitFixture(): string {
    const root = path.join(os.tmpdir(), `forge-bench-git-${GIT_FIXTURE_FILES}`);
    if (!fs.existsSync(path.join(root, '.git', 'HEAD'))) {
        fs.rmSync(root, { recursive: true, force: true });
        for (let i = 0; i < GIT_FIXTURE_FILES; i++) {
            const folder = path.join(root, 'src', `module-${String(Math.floor(i / 100)).padStart(3, '0')}`);
            fs.mkdirSync(folder, { recursive: true });
            fs.writeFileSync(path.join(folder, `file-${String(i).padStart(4, '0')}.ts`), `export const value${i} = ${i};\n`);
        }
        fs.writeFileSync(path.join(root, 'README.md'), '# git benchmark fixture\n');
        git(root, 'init', '-q', '-b', 'main');
        git(root, 'add', '-A');
        git(root, '-c', 'user.name=Forge Bench', '-c', 'user.email=bench@forge.invalid', 'commit', '-q', '-m', 'fixture');
    }
    git(root, 'reset', '-q', '--hard', 'HEAD');
    git(root, 'clean', '-q', '-fd');
    return root;
}

async function measureCount(window: Page, name: ForgeMeasureName): Promise<number> {
    return window.evaluate(n => performance.getEntriesByName(n, 'measure').length, name);
}

async function nextMeasure(window: Page, name: ForgeMeasureName, previousCount: number, timeout = 15_000): Promise<number> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const duration = await window.evaluate(([n, count]) => {
            const entries = performance.getEntriesByName(n as string, 'measure');
            return entries.length > (count as number) ? entries[entries.length - 1].duration : undefined;
        }, [name, previousCount] as const);
        if (duration !== undefined) {
            return duration;
        }
        await sleep(25);
    }
    throw new Error(`No new '${name}' measure within ${timeout} ms`);
}

/** Median of `times` × (type + save, undo + save) in a dedicated fixture repository. */
export async function benchGitStatusAfterSave(times = 3): Promise<number> {
    const root = ensureGitFixture();
    const launched = await launchForge({ workspace: root, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        // The git model starts after the first frame; the branch button shows once the status is known.
        await window.locator('.forge-title-branch').first().waitFor({ timeout: 30_000 });
        const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
        await window.keyboard.press(`${modifier}+P`);
        await window.keyboard.type(path.basename(GIT_FIXTURE_TARGET), { delay: 20 });
        await window.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
        await sleep(300);
        await window.keyboard.press('Enter');
        await window.waitForSelector('.monaco-editor.focused', { timeout: 30_000 });
        await sleep(500);
        const samples: number[] = [];
        for (let i = 0; i < times; i++) {
            for (const edit of ['type', 'undo'] as const) {
                if (edit === 'type') {
                    await window.keyboard.press(`${modifier}+End`);
                    await window.keyboard.type('// changed\n');
                } else {
                    await window.keyboard.press(`${modifier}+Z`);
                }
                await sleep(200);
                const before = await measureCount(window, ForgeMeasure.GitStatusAfterSave);
                await window.keyboard.press(`${modifier}+S`);
                samples.push(await nextMeasure(window, ForgeMeasure.GitStatusAfterSave, before));
                await sleep(500);
            }
        }
        return median(samples);
    } finally {
        await killForge(launched);
        git(root, 'checkout', '-q', '--', '.');
    }
}
