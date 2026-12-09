import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ElectronApplication, Page } from '@playwright/test';
import { ForgeMeasure, ForgeMeasureName, median, ProjectMeasureDetail } from '@forge/core';
import { LaunchedApp, projectPage, sampleMemory, waitForInteractive } from './launch.js';

/**
 * Stage 4 benchmarks: project tabs in one window. Talks to the main process test hook
 * `globalThis.__forgeProjectsTest` (packages/projects/src/electron-main) and clicks the real title bar tabs.
 */

export interface ProjectInfoLike {
    readonly id: string;
    readonly name: string;
    readonly root: string;
    readonly state: 'active' | 'warm' | 'hibernated';
    readonly failed: boolean;
    readonly busy: boolean;
}

export interface SnapshotLike {
    readonly projects: readonly ProjectInfoLike[];
    readonly activeId: string | undefined;
    readonly recent: readonly { readonly id: string; readonly root: string; readonly name: string }[];
}

interface ProjectsTestHook {
    snapshot(): SnapshotLike;
    views(): { projectId: string; webContentsId: number; url: string; visible: boolean }[];
    open(path: string): Promise<string | undefined>;
    activate(id: string): Promise<void>;
    hibernate(id: string): Promise<void>;
    close(id: string): Promise<boolean>;
    configure(settings: { warmLimit: number; hibernateAfterMs: number }): void;
    forgeHome(): string;
}

type HookGlobal = typeof globalThis & { __forgeProjectsTest?: ProjectsTestHook };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function projectsSnapshot(app: ElectronApplication): Promise<SnapshotLike> {
    return app.evaluate(() => {
        const hook = (globalThis as HookGlobal).__forgeProjectsTest;
        if (!hook) {
            throw new Error('globalThis.__forgeProjectsTest is missing in the main process');
        }
        return hook.snapshot();
    });
}

/** Opens a folder as a project tab through the main process; resolves with its id. */
export async function openProject(app: ElectronApplication, folder: string): Promise<string> {
    const id = await app.evaluate(async (_electron, root) => (globalThis as HookGlobal).__forgeProjectsTest!.open(root), folder);
    if (!id) {
        throw new Error(`Could not open ${folder} as a project`);
    }
    return id;
}

export async function hibernateProject(app: ElectronApplication, id: string): Promise<void> {
    await app.evaluate(async (_electron, projectId) => (globalThis as HookGlobal).__forgeProjectsTest!.hibernate(projectId), id);
}

/** Pins the warm limit and hibernation for the run: the views' preference defaults no longer override them. */
export async function configureProjects(app: ElectronApplication, settings: { warmLimit: number; hibernateAfterMs: number }): Promise<void> {
    await app.evaluate((_electron, value) => (globalThis as HookGlobal).__forgeProjectsTest!.configure(value), settings);
}

/** Small project folders for the multi-project benchmark and e2e (kept between runs in the temp dir). */
export function ensureProjectFixtures(count: number): string[] {
    const base = path.join(os.tmpdir(), 'forge-bench-projects');
    const folders: string[] = [];
    for (let i = 1; i <= count; i++) {
        const folder = path.join(base, `project-${i}`);
        if (!fs.existsSync(path.join(folder, 'package.json'))) {
            fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
            fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: `bench-project-${i}`, private: true, scripts: { hello: 'echo hello' } }, undefined, 2));
            for (let f = 0; f < 20; f++) {
                fs.writeFileSync(path.join(folder, 'src', `module-${f}.ts`), `export const value${f} = ${f};\n`);
            }
        }
        folders.push(folder);
    }
    return folders;
}

async function measureCount(page: Page, name: ForgeMeasureName): Promise<number> {
    return page.evaluate(n => performance.getEntriesByName(n, 'measure').length, name);
}

/** Waits for the `previousCount + 1`-th measure `name` on `page` and returns its duration from the detail. */
async function nextProjectMeasure(page: Page, name: ForgeMeasureName, previousCount: number, timeout = 30_000): Promise<number> {
    const handle = await page.waitForFunction(([n, count]) => {
        const entries = performance.getEntriesByName(n as string, 'measure');
        if (entries.length <= (count as number)) {
            return undefined;
        }
        const entry = entries[entries.length - 1] as PerformanceMeasure;
        const detail = entry.detail as { durationMs?: number } | null;
        return detail?.durationMs ?? entry.duration;
    }, [name, previousCount] as const, { timeout, polling: 20 });
    return Number(await handle.jsonValue());
}

/** Clicks the title bar tab of `targetId` in the active project's page. */
async function clickTab(activePage: Page, targetId: string): Promise<void> {
    await activePage.locator(`.forge-project-tab[data-project-id="${targetId}"]`).click();
}

export interface ProjectTimings {
    /** Median click on a warm tab → its view painted. Budget 100 ms. */
    readonly projectSwitchMs: number;
    /** Click on a hibernated tab → its new view interactive. Budget 1.5 s. */
    readonly projectWakeMs: number;
    /** Footprint with 5 open projects: 1 active + 3 warm + 1 hibernated. */
    readonly memory5ProjectsFootprintMb?: number;
    readonly memory5ProjectsTreeRssMb: number;
    /** (memory5Projects − single-project memory) / 3 warm projects. Budget 150 MB + plugins. */
    readonly memoryPerWarmProjectMb?: number;
}

/**
 * Opens 4 more projects next to the launched one (warm limit 3 → 1 active, 3 warm, 1 hibernated), then
 * measures warm switches by clicking tabs, a wake of the hibernated project and the memory with 5 open.
 */
export async function benchProjects(launched: LaunchedApp, singleProjectFootprintMb: number | undefined, settleMs: number): Promise<ProjectTimings> {
    const { app } = launched;
    await configureProjects(app, { warmLimit: 3, hibernateAfterMs: 60 * 60_000 });
    const folders = ensureProjectFixtures(4);
    for (const folder of folders) {
        const id = await openProject(app, folder);
        await waitForInteractive(await projectPage(app, id));
    }
    await sleep(1000);

    // Warm switches: click each warm tab from the currently active page.
    const switches: number[] = [];
    for (let i = 0; i < 6; i++) {
        const snapshot = await projectsSnapshot(app);
        const active = snapshot.activeId!;
        const warm = snapshot.projects.filter(p => p.state === 'warm');
        const target = warm[i % warm.length];
        const activePage = await projectPage(app, active);
        const targetPage = await projectPage(app, target.id);
        const before = await measureCount(targetPage, ForgeMeasure.ProjectSwitch);
        await clickTab(activePage, target.id);
        switches.push(await nextProjectMeasure(targetPage, ForgeMeasure.ProjectSwitch, before));
        await sleep(300);
    }

    // Memory with 5 open projects (one of them hibernated by the warm limit).
    await sleep(settleMs);
    await waitForMemorySettled(app, await activeProjectPage(app));
    const memory = await sampleMemory(app);

    // Wake: click the hibernated tab.
    const wakes: number[] = [];
    for (let i = 0; i < 2; i++) {
        let snapshot = await projectsSnapshot(app);
        let sleeping = snapshot.projects.find(p => p.state === 'hibernated');
        if (!sleeping) {
            const warm = snapshot.projects.find(p => p.state === 'warm')!;
            await hibernateProject(app, warm.id);
            snapshot = await projectsSnapshot(app);
            sleeping = snapshot.projects.find(p => p.state === 'hibernated')!;
        }
        const activePage = await projectPage(app, snapshot.activeId!);
        await clickTab(activePage, sleeping.id);
        const woken = await projectPage(app, sleeping.id);
        wakes.push(await nextProjectMeasure(woken, ForgeMeasure.ProjectWake, 0));
        await sleep(500);
    }

    const memoryPerWarmProjectMb = memory.footprintMb !== undefined && singleProjectFootprintMb !== undefined
        ? (memory.footprintMb - singleProjectFootprintMb) / 3
        : undefined;
    return {
        projectSwitchMs: median(switches),
        projectWakeMs: median(wakes),
        memory5ProjectsFootprintMb: memory.footprintMb,
        memory5ProjectsTreeRssMb: memory.processTreeRssMb,
        memoryPerWarmProjectMb
    };
}

/**
 * Waits until the active view ran the garbage collection it schedules after a start, switch or
 * hibernation (packages/projects, memory-reclaim), then until the footprint is stable: V8 and the OS take
 * up to ~10 s to give the freed pages back, the GPU process keeps its startup raster for 3–6 s. Memory is sampled in that settled state.
 */
export async function waitForMemorySettled(app: ElectronApplication, page: Page, timeout = 30_000): Promise<void> {
    await page.evaluate(async ms => {
        const hook = (window as Window & { __forgeProjectsTest?: { memorySettled?(): Promise<void> } }).__forgeProjectsTest;
        await Promise.race([hook?.memorySettled?.(), new Promise(resolve => setTimeout(resolve, ms))]);
    }, timeout);
    // Stable = three samples 2 s apart within 5 MB: the GPU process drops its startup raster in one step.
    const deadline = Date.now() + 20_000;
    const samples: number[] = [];
    while (Date.now() < deadline) {
        const footprint = (await sampleMemory(app)).footprintMb;
        if (footprint === undefined) {
            return;
        }
        samples.push(footprint);
        const last3 = samples.slice(-3);
        if (last3.length === 3 && Math.max(...last3) - Math.min(...last3) < 5) {
            return;
        }
        await sleep(2000);
    }
}

/** Page of the active project. */
export async function activeProjectPage(app: ElectronApplication): Promise<Page> {
    const snapshot = await projectsSnapshot(app);
    return projectPage(app, snapshot.activeId!);
}

/** Reads the latest ProjectSwitch/ProjectWake detail on a page (e2e). */
export async function latestProjectMeasure(page: Page, name: ForgeMeasureName): Promise<ProjectMeasureDetail | undefined> {
    return page.evaluate(n => {
        const entries = performance.getEntriesByName(n, 'measure');
        const entry = entries[entries.length - 1] as PerformanceMeasure | undefined;
        return (entry?.detail ?? undefined) as ProjectMeasureDetail | undefined;
    }, name);
}
