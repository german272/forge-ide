import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { GitCommitActionArgs, GitLogSelection } from '../git-frontend-api.js';

/** The commits selected in the Log (set by the Log view; the commit commands fall back to it). */
@injectable()
export class GitLogSelectionImpl implements GitLogSelection {

    protected current: GitCommitActionArgs | undefined;
    protected readonly onDidChangeEmitter = new Emitter<GitCommitActionArgs | undefined>();
    readonly onDidChange: Event<GitCommitActionArgs | undefined> = this.onDidChangeEmitter.event;

    get selection(): GitCommitActionArgs | undefined {
        return this.current;
    }

    set(selection: GitCommitActionArgs | undefined): void {
        const next = selection && selection.oids.length > 0 ? { repo: selection.repo, oids: [...selection.oids] } : undefined;
        if (sameSelection(this.current, next)) {
            return;
        }
        this.current = next;
        this.onDidChangeEmitter.fire(next);
    }
}

export function sameSelection(a: GitCommitActionArgs | undefined, b: GitCommitActionArgs | undefined): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b || a.repo !== b.repo || a.oids.length !== b.oids.length) {
        return false;
    }
    return a.oids.every((oid, index) => oid === b.oids[index]);
}
