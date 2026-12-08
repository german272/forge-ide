import { Emitter } from './emitter.js';

export const MAX_PARALLEL_READS = 4;

interface QueuedTask {
    readonly run: () => Promise<void>;
}

export interface WriteOptions {
    /**
     * The write changes the working tree, index or HEAD (commit, checkout, pull, …): status recomputes
     * wait until it finished. Fetch and push do not block status.
     */
    readonly blocksStatus: boolean;
}

/**
 * Per-repository command queue: reads run in parallel (at most 4 at a time), writes strictly one at a
 * time in FIFO order. Reads do not wait for writes (git's own locks keep them consistent and a push
 * waiting for a password must not block `git show` for the diff).
 */
export class GitCommandQueue {

    /** Fires when the last status-blocking write finished. */
    readonly onBlockingWritesDone = new Emitter<void>();

    protected runningReads = 0;
    protected readonly pendingReads: QueuedTask[] = [];
    protected readonly pendingWrites: { task: QueuedTask; options: WriteOptions }[] = [];
    protected writeRunning = false;
    protected blockingRunning = false;

    constructor(protected readonly maxReads: number = MAX_PARALLEL_READS) { }

    /** A status-blocking write is running. */
    get statusBlocked(): boolean {
        return this.blockingRunning;
    }

    get busyWriting(): boolean {
        return this.writeRunning || this.pendingWrites.length > 0;
    }

    read<T>(task: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.pendingReads.push({ run: () => task().then(resolve, reject) });
            this.pumpReads();
        });
    }

    write<T>(task: () => Promise<T>, options: WriteOptions = { blocksStatus: true }): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this.pendingWrites.push({ task: { run: () => task().then(resolve, reject) }, options });
            this.pumpWrites();
        });
    }

    protected pumpReads(): void {
        while (this.runningReads < this.maxReads && this.pendingReads.length > 0) {
            const next = this.pendingReads.shift()!;
            this.runningReads++;
            next.run().finally(() => {
                this.runningReads--;
                this.pumpReads();
            });
        }
    }

    protected pumpWrites(): void {
        if (this.writeRunning) {
            return;
        }
        const next = this.pendingWrites.shift();
        if (!next) {
            return;
        }
        this.writeRunning = true;
        this.blockingRunning = next.options.blocksStatus;
        next.task.run().finally(() => {
            const wasBlocking = this.blockingRunning;
            this.writeRunning = false;
            this.blockingRunning = false;
            this.pumpWrites();
            if (wasBlocking && !this.blockingRunning) {
                this.onBlockingWritesDone.fire();
            }
        });
    }

    dispose(): void {
        this.onBlockingWritesDone.dispose();
    }
}
