import type { GitStatus } from '../../../common/git-protocol.js';

/** Number of conflicted files in a status. */
export function conflictCount(status: GitStatus | undefined): number {
    if (!status) {
        return 0;
    }
    let count = 0;
    for (const change of status.changes) {
        if (change.kind === 'conflict') {
            count++;
        }
    }
    return count;
}

/** What to do about a status: open the conflicts dialog, show a notification, or nothing. */
export type ConflictReaction = 'open-dialog' | 'notify' | undefined;

/**
 * Conflict episodes per repository: the dialog opens once when conflicts appear (0 → N); conflicts that
 * were already there when the window first saw the repository (startup) get a notification instead.
 */
export class ConflictEpisodes {

    protected readonly counts = new Map<string, number>();

    update(repo: string, count: number): ConflictReaction {
        const previous = this.counts.get(repo);
        this.counts.set(repo, count);
        if (count === 0) {
            return undefined;
        }
        if (previous === undefined) {
            return 'notify';
        }
        return previous === 0 ? 'open-dialog' : undefined;
    }

    has(repo: string): boolean {
        return this.counts.has(repo);
    }

    forget(repo: string): void {
        this.counts.delete(repo);
    }

    /** Forgets repositories that are no longer open. */
    retainOnly(repos: ReadonlySet<string>): void {
        for (const repo of [...this.counts.keys()]) {
            if (!repos.has(repo)) {
                this.counts.delete(repo);
            }
        }
    }
}

/** "1 file has conflicts" / "3 files have conflicts". */
export function conflictsMessage(count: number): string {
    return count === 1 ? '1 file has conflicts' : `${count} files have conflicts`;
}
