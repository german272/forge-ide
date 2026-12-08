import type { GitChange } from '../git-protocol.js';
import { Status } from './git-api.js';

/**
 * Our status entries (porcelain v2 XY letters) → the resource groups and Status values of VS Code's git
 * extension (extensions/git/src/repository.ts, with the default `git.untrackedChanges: mixed`: untracked
 * files are in the working tree group and `untrackedChanges` stays empty).
 */

export type FacadeChangeGroup = 'merge' | 'index' | 'workingTree';

export interface MappedChange {
    readonly group: FacadeChangeGroup;
    readonly status: Status;
    /** Repository-relative path (the new one for renames). */
    readonly path: string;
    /** Old path of a rename / copy. */
    readonly origPath?: string;
}

const MERGE_STATUS: Readonly<Record<string, Status>> = {
    DD: Status.BOTH_DELETED,
    AU: Status.ADDED_BY_US,
    UD: Status.DELETED_BY_THEM,
    UA: Status.ADDED_BY_THEM,
    DU: Status.DELETED_BY_US,
    AA: Status.BOTH_ADDED,
    UU: Status.BOTH_MODIFIED
};

const INDEX_STATUS: Readonly<Record<string, Status>> = {
    M: Status.INDEX_MODIFIED,
    A: Status.INDEX_ADDED,
    D: Status.INDEX_DELETED,
    R: Status.INDEX_RENAMED,
    C: Status.INDEX_COPIED,
    // VS Code has no index type-change status; it is a modification of the staged entry.
    T: Status.INDEX_MODIFIED
};

const WORKING_TREE_STATUS: Readonly<Record<string, Status>> = {
    M: Status.MODIFIED,
    D: Status.DELETED,
    A: Status.INTENT_TO_ADD,
    R: Status.INTENT_TO_RENAME,
    T: Status.TYPE_CHANGED
};

/** One status entry → its entries in VS Code's groups (a file staged and modified again is in both). */
export function mapChange(change: GitChange): MappedChange[] {
    const base = change.origPath !== undefined ? { path: change.path, origPath: change.origPath } : { path: change.path };
    const xy = change.xy;
    if (xy === '??' || change.kind === 'untracked') {
        return [{ group: 'workingTree', status: Status.UNTRACKED, ...base }];
    }
    const merge = MERGE_STATUS[xy];
    if (merge !== undefined || change.kind === 'conflict') {
        return [{ group: 'merge', status: merge ?? Status.BOTH_MODIFIED, ...base }];
    }
    const result: MappedChange[] = [];
    const index = INDEX_STATUS[xy.charAt(0)];
    if (index !== undefined) {
        result.push({ group: 'index', status: index, ...base });
    }
    const workingTree = WORKING_TREE_STATUS[xy.charAt(1)];
    if (workingTree !== undefined) {
        result.push({ group: 'workingTree', status: workingTree, ...base });
    }
    return result;
}

export interface MappedGroups {
    readonly merge: MappedChange[];
    readonly index: MappedChange[];
    readonly workingTree: MappedChange[];
}

export function groupChanges(changes: readonly GitChange[]): MappedGroups {
    const groups: MappedGroups = { merge: [], index: [], workingTree: [] };
    for (const change of changes) {
        for (const mapped of mapChange(change)) {
            groups[mapped.group].push(mapped);
        }
    }
    return groups;
}

/** Statuses whose Change has a renameUri (VS Code's Resource.resourceUri picks the new path for these). */
export function isRenameStatus(status: Status): boolean {
    return status === Status.INDEX_RENAMED || status === Status.INDEX_COPIED || status === Status.INTENT_TO_RENAME;
}

/** A letter of `git diff --name-status` → Status, as VS Code's parseGitChanges maps them; undefined = skipped. */
export function statusOfDiffLetter(letter: string): Status | undefined {
    switch (letter.charAt(0)) {
        case 'M': return Status.MODIFIED;
        case 'A': return Status.INDEX_ADDED;
        case 'D': return Status.DELETED;
        case 'R': return Status.INDEX_RENAMED;
        case 'C': return Status.INDEX_COPIED;
        case 'T': return Status.TYPE_CHANGED;
        case 'U': return Status.BOTH_MODIFIED;
        default: return undefined;
    }
}
