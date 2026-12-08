/** Same as DEFAULT_AUTO_FETCH_MINUTES of git-preferences.ts (not imported: that module loads Theia's preference code). */
export const DEFAULT_FETCH_MINUTES = 10;

export interface FetchSchedulerOptions {
    /** Delay of the first fetch after a repository was opened (spec: a minute). */
    readonly firstDelayMs?: number;
    /** Length of a "minute" (tests shrink it). */
    readonly minuteMs?: number;
}

/**
 * Background `git fetch` every N minutes for each open repository (0 = off). The first run comes a minute
 * after the repository was opened. `run` decides whether the repository has remotes and does the fetch.
 */
export class FetchScheduler {

    protected minutes = DEFAULT_FETCH_MINUTES;
    protected readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    protected readonly ranOnce = new Set<string>();
    protected readonly firstDelayMs: number;
    protected readonly minuteMs: number;

    constructor(protected readonly run: (repo: string) => Promise<void>, options: FetchSchedulerOptions = {}) {
        this.firstDelayMs = options.firstDelayMs ?? 60_000;
        this.minuteMs = options.minuteMs ?? 60_000;
    }

    get intervalMinutes(): number {
        return this.minutes;
    }

    setInterval(minutes: number): void {
        const next = Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
        if (next === this.minutes) {
            return;
        }
        this.minutes = next;
        for (const repo of [...this.timers.keys()]) {
            this.schedule(repo);
        }
    }

    add(repo: string): void {
        if (!this.timers.has(repo)) {
            this.schedule(repo);
        }
    }

    remove(repo: string): void {
        clearTimeout(this.timers.get(repo));
        this.timers.delete(repo);
        this.ranOnce.delete(repo);
    }

    has(repo: string): boolean {
        return this.timers.has(repo);
    }

    protected schedule(repo: string): void {
        clearTimeout(this.timers.get(repo));
        if (this.minutes <= 0) {
            // Keep the repository registered (a placeholder timer) so a later interval change re-arms it.
            this.timers.set(repo, setTimeout(() => undefined, 0));
            return;
        }
        const delay = this.ranOnce.has(repo) ? this.minutes * this.minuteMs : Math.min(this.firstDelayMs, this.minutes * this.minuteMs);
        const timer = setTimeout(() => {
            this.ranOnce.add(repo);
            this.run(repo)
                .catch(error => console.warn(`Forge git: background fetch of ${repo} failed`, error))
                .finally(() => {
                    if (this.timers.get(repo) === timer) {
                        this.schedule(repo);
                    }
                });
        }, delay);
        timer.unref?.();
        this.timers.set(repo, timer);
    }

    dispose(): void {
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
    }
}
