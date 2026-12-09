/**
 * Progress of one commit (the strip above the message field): the current step with its own timer, and
 * cancellation. Steps report from CommitActions; Cancel stops between steps and kills a running
 * `git commit` (with its hooks) through the cancel handler of the current step.
 */

/** Checks longer than this, with the window in the background, end with a system notification. */
export const COMMIT_NOTIFY_AFTER_MS = 10_000;

/** How the commit part ended; undefined = nothing was attempted (empty message, nothing selected). */
export type CommitOutcome = 'committed' | 'failed' | 'cancelled';

export interface CommitProgressSnapshot {
    readonly step: string;
    /** Time in the current step. */
    readonly stepElapsedMs: number;
    readonly cancelled: boolean;
    /** The commit part is over (Push may still follow): the strip goes away. */
    readonly finished: boolean;
}

export class CommitProgress {

    protected label = '';
    protected stepStartedAt: number;
    protected readonly startedAt: number;
    protected finishedAt: number | undefined;
    protected cancelRequested = false;
    protected done = false;
    protected result: CommitOutcome | undefined;
    protected cancelHandler: (() => void) | undefined;
    protected readonly listeners = new Set<() => void>();

    constructor(protected readonly now: () => number = Date.now) {
        this.startedAt = now();
        this.stepStartedAt = this.startedAt;
    }

    get cancelled(): boolean {
        return this.cancelRequested;
    }

    get finished(): boolean {
        return this.done;
    }

    get outcome(): CommitOutcome | undefined {
        return this.result;
    }

    /** Since the commit started, until finish(). */
    get elapsedMs(): number {
        return (this.finishedAt ?? this.now()) - this.startedAt;
    }

    snapshot(): CommitProgressSnapshot {
        return { step: this.label, stepElapsedMs: this.now() - this.stepStartedAt, cancelled: this.cancelRequested, finished: this.done };
    }

    /** Checks and commit are over; the total time is kept for the notification. The first call wins. */
    finish(outcome?: CommitOutcome): void {
        if (this.done) {
            return;
        }
        this.done = true;
        this.result = outcome ?? (this.cancelRequested ? 'cancelled' : undefined);
        this.cancelHandler = undefined;
        this.finishedAt = this.now();
        this.fire();
    }

    /** A new step; `onCancel` stops its work (e.g. kills git). Ignored once cancelled. */
    step(label: string, onCancel?: () => void): void {
        if (this.cancelRequested || this.done) {
            return;
        }
        this.label = label;
        this.stepStartedAt = this.now();
        this.cancelHandler = onCancel;
        this.fire();
    }

    cancel(): void {
        if (this.cancelRequested || this.done) {
            return;
        }
        this.cancelRequested = true;
        this.label = 'Cancelling…';
        const handler = this.cancelHandler;
        this.cancelHandler = undefined;
        this.fire();
        handler?.();
    }

    onChange(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    protected fire(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

/** "0s", "12s", "1:05", "1:02:03". */
export function formatElapsed(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    if (total < 60) {
        return `${total}s`;
    }
    const seconds = total % 60;
    const minutes = Math.floor(total / 60) % 60;
    const hours = Math.floor(total / 3600);
    const ss = String(seconds).padStart(2, '0');
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}

/** A system notification when the checks took a while and the user is looking elsewhere. */
export function shouldNotifyCommitEnd(outcome: CommitOutcome | undefined, elapsedMs: number, windowFocused: boolean): boolean {
    return (outcome === 'committed' || outcome === 'failed') && !windowFocused && elapsedMs >= COMMIT_NOTIFY_AFTER_MS;
}

/** Label of the `git commit` step: hooks are the slow part users wait for. */
export function commitStepLabel(runHooks: boolean, repoName: string | undefined): string {
    const where = repoName ? ` in ${repoName}` : '';
    return runHooks ? `Running Git hooks and committing${where}…` : `Committing${where}…`;
}
