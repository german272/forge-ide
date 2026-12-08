import type { ProjectsSnapshot } from './projects-protocol.js';

/**
 * All project views share one renderer process and one V8 heap (`--process-per-site`). That process
 * always shows the active view, so Chromium never puts it in background mode and V8 keeps the garbage of
 * switches, wakes and hibernations: ~150 MB per warm project instead of ~75 MB after a full GC
 * (docs/stage4-design.md, «Память»). The active view runs one full GC (`gc()`, `--js-flags=--expose-gc`
 * from the main module) in idle time a few seconds after such an event; this file decides when.
 */

export interface ReclaimTimers {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
    now(): number;
}

export interface MemoryReclaimOptions {
    /** Quiet time after the last event before the GC: switches in a row collect once. */
    readonly delayMs: number;
    /** At most one GC per this interval (a full GC pauses the shared renderer for ~40–100 ms). */
    readonly minIntervalMs: number;
}

export const DEFAULT_MEMORY_RECLAIM: MemoryReclaimOptions = { delayMs: 3000, minIntervalMs: 15_000 };

/** Debounces reclaim requests and keeps the GCs apart. `run` is called at most once per request burst. */
export class MemoryReclaimScheduler {
    protected handle: unknown;
    protected lastRunAt: number | undefined;

    constructor(
        protected readonly run: () => void,
        protected readonly timers: ReclaimTimers,
        protected readonly options: MemoryReclaimOptions = DEFAULT_MEMORY_RECLAIM
    ) { }

    get pending(): boolean {
        return this.handle !== undefined;
    }

    request(): void {
        this.schedule(this.options.delayMs);
    }

    dispose(): void {
        this.cancel();
    }

    protected schedule(ms: number): void {
        this.cancel();
        this.handle = this.timers.setTimeout(() => this.fire(), ms);
    }

    protected fire(): void {
        this.handle = undefined;
        const now = this.timers.now();
        if (this.lastRunAt !== undefined && now - this.lastRunAt < this.options.minIntervalMs) {
            this.schedule(this.lastRunAt + this.options.minIntervalMs - now);
            return;
        }
        this.lastRunAt = now;
        this.run();
    }

    protected cancel(): void {
        if (this.handle !== undefined) {
            this.timers.clearTimeout(this.handle);
            this.handle = undefined;
        }
    }
}

/**
 * The snapshot change left garbage in the shared heap: another view became active (the previous one is
 * warm now) or a view was destroyed (hibernated or closed).
 */
export function snapshotLeavesGarbage(previous: ProjectsSnapshot | undefined, next: ProjectsSnapshot): boolean {
    if (!previous) {
        return false;
    }
    if (previous.activeId !== next.activeId) {
        return true;
    }
    const live = new Set(next.projects.filter(project => project.state !== 'hibernated').map(project => project.id));
    return previous.projects.some(project => project.state !== 'hibernated' && !live.has(project.id));
}
