import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Page } from '@playwright/test';
import { ForgeMeasure, ForgeMeasureName, median } from '@forge/core';
import { killForge, launchForge, waitForInteractive } from './launch.js';

/**
 * Stage 6 budget «Первые 500 коммитов в Log ≤ 300 мс»: open the Log (palette «Git: Show Log») on a fixture
 * repository with ~2 000 commits, branches and merges, and read ForgeMeasure.GitLogFirstPage, which
 * packages/git records from the request of the first page (500 commits with the graph) to the frame that
 * painted its rows. Then the Log is reloaded a few times by external ref changes (a tag created and
 * deleted from the command line, like a fetch would do) and each reload's first page is measured too.
 */

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Segments of «30 commits on main, a 15-commit feature branch, a merge»: 40 × 46 = 1 840 commits. */
const SEGMENTS = 40;
const MAIN_COMMITS = 30;
const FEATURE_COMMITS = 15;
export const GIT_LOG_FIXTURE_COMMITS = SEGMENTS * (MAIN_COMMITS + FEATURE_COMMITS + 1);
const RELOAD_TAG_PREFIX = 'refs/tags/forge-bench-reload-';

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' };

function git(cwd: string, args: readonly string[], input?: string): void {
    execFileSync('git', args, { cwd, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'pipe'], env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 });
}

/** A `git fast-import` stream: main with merged feature branches (the last few left unmerged), tags, origin/main. */
export function gitLogFixtureStream(): string {
    const out: string[] = [];
    let mark = 0;
    let time = 1_700_000_000;
    const data = (text: string): string => `data ${Buffer.byteLength(text)}\n${text}\n`;
    const commit = (ref: string, message: string, from: number | undefined, merge?: number): number => {
        mark++;
        time += 60;
        const author = mark % 3 === 0 ? 'Bob Bench <bob@bench.invalid>' : 'Ann Bench <ann@bench.invalid>';
        out.push(`commit ${ref}\nmark :${mark}\nauthor ${author} ${time} +0000\ncommitter ${author} ${time} +0000\n${data(message)}`);
        if (from !== undefined) {
            out.push(`from :${from}\n`);
        }
        if (merge !== undefined) {
            out.push(`merge :${merge}\n`);
        }
        out.push(`M 644 inline src/file-${mark % 50}.ts\n${data(`export const value = ${mark};\n`)}\n`);
        return mark;
    };
    let main: number | undefined;
    const unmergedFrom = SEGMENTS - 3;
    for (let segment = 0; segment < SEGMENTS; segment++) {
        const base = main;
        for (let i = 0; i < MAIN_COMMITS; i++) {
            main = commit('refs/heads/main', `Main change ${segment}.${i}`, main);
        }
        let feature = base ?? main;
        const branch = `refs/heads/feature/${segment}`;
        for (let i = 0; i < FEATURE_COMMITS; i++) {
            feature = commit(branch, `Feature ${segment} step ${i}`, feature);
        }
        if (segment < unmergedFrom) {
            main = commit('refs/heads/main', `Merge branch 'feature/${segment}'`, main, feature);
        } else {
            main = commit('refs/heads/main', `Main change ${segment}.end`, main);
        }
        if (segment % 10 === 0 && main !== undefined) {
            out.push(`reset refs/tags/v${segment / 10}.0\nfrom :${main}\n\n`);
        }
    }
    out.push(`reset refs/remotes/origin/main\nfrom :${main}\n\n`);
    return out.join('');
}

/** The fixture repository, created once and reused. */
export function ensureGitLogFixture(): string {
    const root = path.join(os.tmpdir(), `forge-bench-git-log-${GIT_LOG_FIXTURE_COMMITS}`);
    if (!fs.existsSync(path.join(root, '.git', 'HEAD'))) {
        fs.rmSync(root, { recursive: true, force: true });
        fs.mkdirSync(root, { recursive: true });
        git(root, ['init', '-q', '-b', 'main']);
        git(root, ['fast-import', '--quiet'], gitLogFixtureStream());
        git(root, ['reset', '-q', '--hard', 'main']);
    }
    removeReloadTags(root);
    return root;
}

function removeReloadTags(root: string): void {
    const tags = execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/tags'], { cwd: root, encoding: 'utf8', env: GIT_ENV })
        .split('\n').filter(ref => ref.startsWith(RELOAD_TAG_PREFIX));
    for (const ref of tags) {
        git(root, ['update-ref', '-d', ref]);
    }
}

async function measureCount(window: Page, name: ForgeMeasureName): Promise<number> {
    return window.evaluate(n => performance.getEntriesByName(n, 'measure').length, name);
}

async function nextMeasure(window: Page, name: ForgeMeasureName, previousCount: number, timeout = 30_000): Promise<number> {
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

/** Median of the first open of the Log and `reloads` reloads after external ref changes. */
export async function benchGitLogFirstPage(reloads = 4): Promise<number> {
    const root = ensureGitLogFixture();
    const launched = await launchForge({ workspace: root, plugins: false });
    try {
        const { window } = launched;
        await waitForInteractive(window);
        await window.locator('.forge-title-branch').first().waitFor({ timeout: 30_000 });
        const samples: number[] = [];

        let before = await measureCount(window, ForgeMeasure.GitLogFirstPage);
        await window.keyboard.press('F1');
        await window.locator('.quick-input-widget').waitFor({ state: 'visible', timeout: 30_000 });
        await window.keyboard.type('Git: Show Log', { delay: 10 });
        await window.locator('.quick-input-list .monaco-list-row', { hasText: 'Git: Show Log' }).first().click();
        samples.push(await nextMeasure(window, ForgeMeasure.GitLogFirstPage, before));
        await window.locator('.forge-git-log-row').first().waitFor({ timeout: 30_000 });
        await sleep(1_000);

        for (let i = 0; i < reloads; i++) {
            before = await measureCount(window, ForgeMeasure.GitLogFirstPage);
            git(root, ['update-ref', `${RELOAD_TAG_PREFIX}${i}`, 'HEAD~5']);
            samples.push(await nextMeasure(window, ForgeMeasure.GitLogFirstPage, before));
            await sleep(800);
        }
        return median(samples);
    } finally {
        await killForge(launched);
        removeReloadTags(root);
    }
}
