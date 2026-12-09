import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createRequire } from 'module';
import { ForgeMark, median, percentile } from '@forge/core';
import { benchSearch, benchTerminal, benchTreeExpand } from './interactive.js';
import { benchGitStatusAfterSave } from './git.js';
import { benchGitLogFirstPage } from './git-log.js';
import { benchFileOpen1Mb } from './file-open.js';
import { benchProjects, projectsSnapshot, waitForMemorySettled } from './projects.js';
import { APP_DIR, killForge, LaunchedApp, launchForge, REPO_ROOT, sampleMemory, waitForInteractive, waitForMark } from './launch.js';

interface BenchArgs {
    workspace: string;
    runs: number;
    scenarios: Scenario[];
    file: string;
    settleMs: number;
    keystrokes: number;
    out: string;
    /** Stage 2+ budgets: tree expand (own fixture launch), Find in Files and terminal panel timings. */
    interactive: boolean;
    query: string;
    /** Stage 4: 5 project tabs (switch, wake, memory) and the cold start that restores them. */
    projects: boolean;
}

type Scenario = 'bare' | 'plugins';

type Metrics = Record<string, number>;

function parseArgs(argv: readonly string[]): BenchArgs {
    const get = (name: string): string | undefined => {
        const i = argv.indexOf(`--${name}`);
        return i >= 0 ? argv[i + 1] : undefined;
    };
    // --quick: a ~40 s smoke run for everyday changes (3 runs, bare only, short settle).
    // The full run (5 runs, both scenarios) is for stage acceptance and CI.
    const quick = argv.includes('--quick');
    const scenario = get('scenario') ?? (quick ? 'bare' : 'all');
    return {
        workspace: path.resolve(get('workspace') ?? process.env.FORGE_BENCH_WORKSPACE ?? REPO_ROOT),
        runs: Number(get('runs') ?? (quick ? 3 : 5)),
        scenarios: scenario === 'all' ? ['bare', 'plugins'] : [scenario as Scenario],
        file: get('file') ?? 'package.json',
        settleMs: Number(get('settle') ?? (quick ? 3000 : 8000)),
        keystrokes: Number(get('keys') ?? (quick ? 60 : 120)),
        out: path.resolve(get('out') ?? path.join(REPO_ROOT, quick ? 'perf-results/quick' : 'perf-results')),
        interactive: !argv.includes('--no-interactive'),
        query: get('query') ?? 'import',
        projects: !argv.includes('--no-projects')
    };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Wall time of the phases of one run, printed after it: where a slow benchmark spends its time. */
class PhaseTimer {
    protected last = Date.now();
    protected readonly phases: string[] = [];

    done(name: string): void {
        const now = Date.now();
        this.phases.push(`${name} ${((now - this.last) / 1000).toFixed(1)} s`);
        this.last = now;
    }

    summary(): string {
        return this.phases.join(', ');
    }
}

/** Opens `file` through Quick Open, types into it and returns input→next-frame latencies. */
async function measureTyping(launched: LaunchedApp, file: string, keystrokes: number): Promise<number[]> {
    const { window } = launched;
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await window.keyboard.press(`${modifier}+P`);
    await window.keyboard.type(file, { delay: 20 });
    await window.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 30_000 });
    await sleep(300);
    await window.keyboard.press('Enter');
    await window.waitForSelector('.monaco-editor.focused', { timeout: 30_000 });
    await window.keyboard.press(`${modifier}+End`);
    await sleep(500);
    await window.evaluate(() => {
        const samples: number[] = [];
        (window as unknown as { __forgeLatency: number[] }).__forgeLatency = samples;
        document.addEventListener('keydown', event => {
            const start = event.timeStamp;
            requestAnimationFrame(() => samples.push(performance.now() - start));
        }, { capture: true });
    });
    const text = 'const forgeBenchmarkValue = computeSomething(42);\n';
    let typed = '';
    while (typed.length < keystrokes) {
        typed += text;
    }
    await window.keyboard.type(typed.slice(0, keystrokes), { delay: 30 });
    await sleep(300);
    return window.evaluate(() => (window as unknown as { __forgeLatency: number[] }).__forgeLatency);
}

async function runOnce(args: BenchArgs, scenario: Scenario): Promise<Metrics> {
    const targetFile = path.join(args.workspace, args.file);
    const mtimeBefore = fs.existsSync(targetFile) ? fs.statSync(targetFile).mtimeMs : undefined;
    // Own profile folder: the stage 4 cold start relaunches with the same session.
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-bench-'));
    const phases = new PhaseTimer();
    const launched = await launchForge({ workspace: args.workspace, plugins: scenario === 'plugins', profileDir });
    let projectsOpened = false;
    try {
        const interactiveAt = await waitForInteractive(launched.window);
        const firstMark = await waitForMark(launched.window, ForgeMark.FrontendInit);
        const metrics: Metrics = {
            coldStartMs: interactiveAt - launched.launchStartedAt,
            rendererBootMs: interactiveAt - firstMark
        };
        phases.done('start');
        await sleep(args.settleMs);
        await waitForMemorySettled(launched.app, launched.window);
        const memory = await sampleMemory(launched.app);
        phases.done('memory');
        metrics.memoryTreeRssMb = memory.processTreeRssMb;
        metrics.memoryElectronMb = memory.electronWorkingSetMb;
        if (memory.footprintMb !== undefined) {
            metrics.memoryFootprintMb = memory.footprintMb;
        }
        if (mtimeBefore !== undefined && args.keystrokes > 0) {
            const latencies = await measureTyping(launched, args.file, args.keystrokes);
            if (latencies.length > 0) {
                metrics.inputLatencyP50Ms = percentile(latencies, 50);
                metrics.inputLatencyP95Ms = percentile(latencies, 95);
            }
            phases.done('typing');
        }
        if (args.interactive) {
            try {
                Object.assign(metrics, await benchSearch(launched.window, args.query));
            } catch (error) {
                console.warn(`  search benchmark skipped: ${(error as Error).message}`);
            }
            phases.done('search');
            try {
                const terminal = await benchTerminal(launched.window);
                for (const [key, value] of Object.entries(terminal)) {
                    if (typeof value === 'number') {
                        metrics[key] = value;
                    }
                }
            } catch (error) {
                console.warn(`  terminal benchmark skipped: ${(error as Error).message}`);
            }
            phases.done('terminal');
            if (args.projects) {
                try {
                    const projects = await benchProjects(launched, metrics.memoryFootprintMb, args.settleMs);
                    for (const [key, value] of Object.entries(projects)) {
                        if (typeof value === 'number') {
                            metrics[key] = value;
                        }
                    }
                    projectsOpened = true;
                    // session.json is written with a 1 s debounce.
                    await sleep(1500);
                } catch (error) {
                    console.warn(`  projects benchmark skipped: ${(error as Error).message}`);
                }
                phases.done('projects');
            }
        }
        await killForge(launched);
        phases.done('quit');
        if (projectsOpened) {
            try {
                metrics.coldStart5ProjectsMs = await coldStartWithSession(args, scenario, profileDir);
            } catch (error) {
                console.warn(`  5-project cold start skipped: ${(error as Error).message}`);
            }
            phases.done('5-project start');
        }
        console.log(`  phases: ${phases.summary()}`);
        return metrics;
    } finally {
        await killForge(launched);
        fs.rmSync(profileDir, { recursive: true, force: true });
        if (mtimeBefore !== undefined && fs.statSync(targetFile).mtimeMs !== mtimeBefore) {
            throw new Error(`${targetFile} was modified during the benchmark: restore it from git`);
        }
    }
}

/** Relaunch with the profile of the previous run: the session restores 5 project tabs (budget 2.5 s). */
async function coldStartWithSession(args: BenchArgs, scenario: Scenario, profileDir: string): Promise<number> {
    const launched = await launchForge({ workspace: args.workspace, plugins: scenario === 'plugins', profileDir });
    try {
        const interactiveAt = await waitForInteractive(launched.window);
        const snapshot = await projectsSnapshot(launched.app);
        if (snapshot.projects.length < 5) {
            throw new Error(`the session restored ${snapshot.projects.length} tabs instead of 5`);
        }
        return interactiveAt - launched.launchStartedAt;
    } finally {
        await killForge(launched);
    }
}

function countFiles(dir: string): number {
    try {
        return execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n').filter(Boolean).length;
    } catch {
        return -1;
    }
}

function readVersion(pkg: string): string {
    const file = createRequire(path.join(APP_DIR, 'package.json')).resolve(`${pkg}/package.json`);
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }).version;
}

function table(rows: Record<string, Metrics>): string {
    const scenarios = Object.keys(rows);
    const metrics = [...new Set(scenarios.flatMap(s => Object.keys(rows[s])))];
    const lines = [['metric', ...scenarios].join(' | '), ['---', ...scenarios.map(() => '---:')].join(' | ')];
    for (const metric of metrics) {
        lines.push([metric, ...scenarios.map(s => rows[s][metric]?.toFixed(0) ?? '—')].join(' | '));
    }
    return lines.join('\n');
}

async function main(): Promise<void> {
    const startedAt = Date.now();
    const args = parseArgs(process.argv.slice(2));
    const trackedFiles = countFiles(args.workspace);
    console.log(`Workspace: ${args.workspace} (${trackedFiles} tracked files), ${args.runs} runs per scenario`);
    const result: { meta: Record<string, unknown>; scenarios: Record<string, { runs: Metrics[]; median: Metrics }> } = {
        meta: {
            date: new Date().toISOString(),
            workspace: args.workspace,
            trackedFiles,
            runs: args.runs,
            theia: readVersion('@theia/core'),
            electron: readVersion('electron'),
            platform: `${process.platform} ${os.release()} ${process.arch}`,
            cpu: os.cpus()[0]?.model,
            totalMemGb: Math.round(os.totalmem() / 1024 ** 3)
        },
        scenarios: {}
    };
    for (const scenario of args.scenarios) {
        const runs: Metrics[] = [];
        for (let i = 0; i < args.runs; i++) {
            const metrics = await runOnce(args, scenario);
            if (args.interactive && scenario === 'bare') {
                try {
                    metrics.treeExpand10kMs = await benchTreeExpand();
                } catch (error) {
                    console.warn(`  tree benchmark skipped: ${(error as Error).message}`);
                }
                try {
                    metrics.fileOpen1MbMs = await benchFileOpen1Mb();
                } catch (error) {
                    console.warn(`  file open benchmark skipped: ${(error as Error).message}`);
                }
                try {
                    metrics.gitStatusAfterSaveMs = await benchGitStatusAfterSave();
                } catch (error) {
                    console.warn(`  git status benchmark skipped: ${(error as Error).message}`);
                }
                try {
                    metrics.gitLogFirstPageMs = await benchGitLogFirstPage();
                } catch (error) {
                    console.warn(`  git log benchmark skipped: ${(error as Error).message}`);
                }
            }
            runs.push(metrics);
            console.log(`[${scenario}] run ${i + 1}/${args.runs}: ${Object.entries(metrics).map(([k, v]) => `${k}=${v.toFixed(0)}`).join(' ')}`);
        }
        const keys = [...new Set(runs.flatMap(r => Object.keys(r)))];
        const med: Metrics = {};
        for (const key of keys) {
            med[key] = median(runs.map(r => r[key]).filter(v => typeof v === 'number'));
        }
        result.scenarios[scenario] = { runs, median: med };
    }
    fs.mkdirSync(args.out, { recursive: true });
    const json = JSON.stringify(result, undefined, 2);
    fs.writeFileSync(path.join(args.out, 'latest.json'), json);
    fs.writeFileSync(path.join(args.out, `perf-${result.meta.date as string}.json`.replace(/:/g, '-')), json);
    const medians: Record<string, Metrics> = {};
    for (const [name, data] of Object.entries(result.scenarios)) {
        medians[name] = data.median;
    }
    console.log(`\nMedians (ms / MB):\n${table(medians)}`);
    console.log(`\nBenchmark took ${Math.round((Date.now() - startedAt) / 1000)} s`);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
