/**
 * Bookkeeping of the warm shell pool (spec "Мгновенный первый терминал": one ready shell per project
 * plus one reserve). Pure: shells are created and killed through the host, timers are injectable.
 *
 * - Every warmed root keeps 1 idle shell; the active root (last warmed or taken from) keeps 2, so the
 *   first click and the next [+] are both instant.
 * - Refills run in the background after a delay, one shell at a time, so that a shell starting up does not
 *   compete with the terminal the user has just opened.
 * - A root whose shells keep dying before they are ready stops refilling until it is warmed again.
 */

export interface WarmPoolHost<S> {
    /** Starts a default-profile shell in the root; undefined when it cannot be started. */
    spawn(root: string): Promise<S | undefined>;
    kill(shell: S): void;
    /** The shell has printed its first prompt. */
    isReady(shell: S): boolean;
}

export type TimerHandle = () => void;

export interface WarmPoolOptions {
    /** Delay before the first shell of a newly warmed root (ms). */
    readonly firstDelay: number;
    /** Delay before each further shell (after a take, for the reserve, after an exit) (ms). */
    readonly refillDelay: number;
    /** Consecutive shells that die before being ready after which a root stops refilling. */
    readonly maxFailures: number;
    /** Schedules a callback; returns a function that cancels it. */
    readonly setTimer: (callback: () => void, ms: number) => TimerHandle;
}

export const DEFAULT_WARM_POOL_OPTIONS: WarmPoolOptions = {
    firstDelay: 0,
    refillDelay: 1500,
    maxFailures: 3,
    setTimer: (callback, ms) => {
        const handle = setTimeout(callback, ms);
        handle.unref?.();
        return () => clearTimeout(handle);
    }
};

interface RootEntry<S> {
    readonly shells: S[];
    /** Spawns in flight. */
    spawning: number;
    failures: number;
    cancelTimer?: TimerHandle;
}

export class WarmPool<S> {

    protected readonly roots = new Map<string, RootEntry<S>>();
    protected active: string | undefined;
    protected disposed = false;

    constructor(protected readonly host: WarmPoolHost<S>, protected readonly options: WarmPoolOptions = DEFAULT_WARM_POOL_OPTIONS) { }

    /** Keeps shells ready for the root and makes it the active root. Idempotent. */
    warm(root: string): void {
        if (this.disposed) {
            return;
        }
        let entry = this.roots.get(root);
        if (!entry) {
            entry = { shells: [], spawning: 0, failures: 0 };
            this.roots.set(root, entry);
        } else {
            entry.failures = 0;
        }
        this.setActive(root);
        this.scheduleRefill(root, entry.shells.length + entry.spawning === 0 ? this.options.firstDelay : this.options.refillDelay);
    }

    /** Stops warming the root and kills its idle shells. */
    release(root: string): void {
        const entry = this.roots.get(root);
        if (!entry) {
            return;
        }
        this.roots.delete(root);
        entry.cancelTimer?.();
        for (const shell of entry.shells.splice(0)) {
            this.host.kill(shell);
        }
        if (this.active === root) {
            this.active = undefined;
        }
    }

    /**
     * Takes an idle shell of the root (a ready one first, else the oldest starting one); undefined when the
     * root is not warmed or has none. Schedules a refill.
     */
    take(root: string): S | undefined {
        const entry = this.roots.get(root);
        if (!entry) {
            return undefined;
        }
        this.setActive(root);
        let index = entry.shells.findIndex(shell => this.host.isReady(shell));
        if (index < 0 && entry.shells.length > 0) {
            index = 0;
        }
        const shell = index >= 0 ? entry.shells.splice(index, 1)[0] : undefined;
        this.scheduleRefill(root, this.options.refillDelay);
        return shell;
    }

    /** True when the shell is an idle pool shell. */
    has(shell: S): boolean {
        for (const entry of this.roots.values()) {
            if (entry.shells.includes(shell)) {
                return true;
            }
        }
        return false;
    }

    /** An idle pool shell exited: forget it and refill (unless it keeps failing). */
    onExit(shell: S, wasReady: boolean): void {
        for (const [root, entry] of this.roots) {
            const index = entry.shells.indexOf(shell);
            if (index < 0) {
                continue;
            }
            entry.shells.splice(index, 1);
            entry.failures = wasReady ? 0 : entry.failures + 1;
            this.scheduleRefill(root, this.options.refillDelay);
            return;
        }
    }

    /** Idle shells per root (for tests and diagnostics). */
    sizes(): Map<string, number> {
        return new Map([...this.roots].map(([root, entry]) => [root, entry.shells.length]));
    }

    get activeRoot(): string | undefined {
        return this.active;
    }

    /** Kills every idle shell and stops refilling. */
    dispose(): void {
        this.disposed = true;
        for (const root of [...this.roots.keys()]) {
            this.release(root);
        }
    }

    protected desired(root: string): number {
        return root === this.active ? 2 : 1;
    }

    protected setActive(root: string): void {
        if (this.active === root) {
            return;
        }
        const previous = this.active;
        this.active = root;
        if (previous !== undefined) {
            this.trim(previous);
        }
    }

    /** Kills shells above the desired count (the reserve moved to another root): not-ready ones first. */
    protected trim(root: string): void {
        const entry = this.roots.get(root);
        if (!entry) {
            return;
        }
        while (entry.shells.length > this.desired(root)) {
            let index = entry.shells.findIndex(shell => !this.host.isReady(shell));
            if (index < 0) {
                index = entry.shells.length - 1;
            }
            this.host.kill(entry.shells.splice(index, 1)[0]);
        }
    }

    protected scheduleRefill(root: string, delay: number): void {
        const entry = this.roots.get(root);
        if (!entry || this.disposed || entry.cancelTimer) {
            return;
        }
        if (entry.failures >= this.options.maxFailures || entry.shells.length + entry.spawning >= this.desired(root)) {
            return;
        }
        entry.cancelTimer = this.options.setTimer(() => {
            entry.cancelTimer = undefined;
            this.refill(root, entry);
        }, delay);
    }

    protected refill(root: string, entry: RootEntry<S>): void {
        if (this.roots.get(root) !== entry || this.disposed) {
            return;
        }
        if (entry.failures >= this.options.maxFailures || entry.shells.length + entry.spawning >= this.desired(root)) {
            return;
        }
        entry.spawning++;
        this.host.spawn(root).then(shell => {
            entry.spawning--;
            if (!shell) {
                entry.failures++;
            } else if (this.roots.get(root) !== entry || this.disposed || entry.shells.length >= this.desired(root)) {
                // Released or no longer needed while starting.
                this.host.kill(shell);
                return;
            } else {
                entry.shells.push(shell);
            }
            this.scheduleRefill(root, this.options.refillDelay);
        }, () => {
            entry.spawning--;
            entry.failures++;
            this.scheduleRefill(root, this.options.refillDelay);
        });
    }
}
