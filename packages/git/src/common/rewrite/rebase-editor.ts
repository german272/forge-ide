import type { GitRebaseAction, GitRebaseEntry } from '../git-advanced-protocol.js';
import type { GitRebasePlanCommit } from './rebase-plan.js';
import { defaultSquashMessage, squashGroups, validateRebaseEntries } from './rebase-todo.js';

export interface RebaseEditorRow {
    readonly commit: GitRebasePlanCommit;
    action: GitRebaseAction;
    /** The edited message of a 'reword' row (undefined = not edited: the commit's message). */
    message?: string;
}

/** What the message editor of the dialog edits for the selected row. */
export interface RebaseMessageTarget {
    /** reword: this commit's new message; squash: the message of the squash group; none: read-only. */
    readonly kind: 'reword' | 'squash' | 'none';
    readonly text: string;
    /** Rows (indices) the message belongs to. */
    readonly rows: readonly number[];
}

/**
 * State of the interactive rebase dialog (pure logic, unit-tested): rows oldest first, an action per row,
 * reordering, reword messages and squash group messages. A squash group message is kept per group head
 * commit and sent on the group's first 'squash' entry (see rebase-todo.ts).
 */
export class RebaseEditorModel {

    readonly rows: RebaseEditorRow[];
    protected readonly planOids: readonly string[];
    /** Edited squash group messages by the oid of the group's head commit. */
    protected readonly groupMessages = new Map<string, string>();

    constructor(commits: readonly GitRebasePlanCommit[]) {
        this.rows = commits.map(commit => ({ commit, action: 'pick' }));
        this.planOids = commits.map(commit => commit.oid);
    }

    get length(): number {
        return this.rows.length;
    }

    setAction(index: number, action: GitRebaseAction): void {
        const row = this.rows[index];
        if (row) {
            row.action = action;
        }
    }

    /** Moves row `from` to position `to` (both clamped); returns the new index of the row. */
    move(from: number, to: number): number {
        if (from < 0 || from >= this.rows.length) {
            return from;
        }
        const target = Math.max(0, Math.min(this.rows.length - 1, to));
        if (target === from) {
            return from;
        }
        const [row] = this.rows.splice(from, 1);
        this.rows.splice(target, 0, row);
        return target;
    }

    /** The squash group (indices, head first) containing `index`, when it has at least one 'squash'. */
    protected squashGroupOf(index: number): number[] | undefined {
        const group = squashGroups(this.rows.map(row => row.action)).find(g => g.includes(index));
        return group && group.some(i => this.rows[i].action === 'squash') ? group : undefined;
    }

    /** The message of a row as it will be after the rebase (reword edits applied). */
    protected effectiveMessage(index: number): string {
        const row = this.rows[index];
        return row.action === 'reword' && row.message !== undefined ? row.message : row.commit.message;
    }

    messageTarget(index: number): RebaseMessageTarget {
        const row = this.rows[index];
        if (!row) {
            return { kind: 'none', text: '', rows: [] };
        }
        const group = row.action === 'drop' ? undefined : this.squashGroupOf(index);
        if (group) {
            const head = this.rows[group[0]].commit.oid;
            const text = this.groupMessages.get(head)
                ?? defaultSquashMessage(group.filter(i => this.rows[i].action !== 'fixup').map(i => this.effectiveMessage(i)));
            return { kind: 'squash', text, rows: group };
        }
        if (row.action === 'reword') {
            return { kind: 'reword', text: this.effectiveMessage(index), rows: [index] };
        }
        return { kind: 'none', text: row.commit.message, rows: [index] };
    }

    /** Edits the message of the selected row's target (no-op for 'none'). */
    setMessage(index: number, text: string): void {
        const target = this.messageTarget(index);
        if (target.kind === 'reword') {
            this.rows[index].message = text;
        } else if (target.kind === 'squash') {
            this.groupMessages.set(this.rows[target.rows[0]].commit.oid, text);
        }
    }

    /** The request entries, oldest first. */
    entries(): GitRebaseEntry[] {
        const entries: GitRebaseEntry[] = this.rows.map(row => ({
            oid: row.commit.oid,
            action: row.action,
            ...(row.action === 'reword' && row.message !== undefined && row.message !== row.commit.message ? { message: row.message } : {})
        }));
        for (const group of squashGroups(this.rows.map(row => row.action))) {
            const message = this.groupMessages.get(this.rows[group[0]].commit.oid);
            const firstSquash = group.find(i => this.rows[i].action === 'squash');
            if (message !== undefined && firstSquash !== undefined) {
                entries[firstSquash] = { ...entries[firstSquash], message };
            }
        }
        return entries;
    }

    /** Why the current state cannot be rebased, or undefined. */
    validate(): string | undefined {
        return validateRebaseEntries(this.planOids, this.entries());
    }

    /** Anything differs from «pick everything in the original order». */
    get changed(): boolean {
        return this.rows.some((row, i) => row.action !== 'pick' || row.commit.oid !== this.planOids[i]);
    }
}
