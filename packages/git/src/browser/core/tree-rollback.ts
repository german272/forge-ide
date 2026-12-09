/**
 * Rollback from the project tree: which changed files the selected files and folders cover. Pure (no
 * Theia imports), unit-tested. Unversioned files are left alone, as in the Commit tool window.
 */
import type { GitChange } from '../../common/git-protocol.js';
import { isEqualOrInside, joinPath } from './git-paths.js';

export interface TreeRollbackRepo {
    readonly root: string;
    readonly changes: readonly GitChange[];
}

export interface TreeRollbackGroup {
    readonly repo: string;
    /** Repository-relative paths for GitServer.rollback (both sides of a rename). */
    readonly paths: readonly string[];
}

export interface TreeRollbackPlan {
    readonly groups: readonly TreeRollbackGroup[];
    /** Absolute paths of the rolled back files, for the confirmation list and reloading editors. */
    readonly files: readonly string[];
    /** Files added to git: «Delete local copies» applies to them. */
    readonly addedCount: number;
}

/** Changed, versioned files inside the selection (a selected folder covers everything under it). */
export function treeRollbackPlan(selected: readonly string[], repos: readonly TreeRollbackRepo[]): TreeRollbackPlan {
    const groups: TreeRollbackGroup[] = [];
    const files: string[] = [];
    let addedCount = 0;
    // Nested repositories: a change belongs to the deepest repository, which lists it itself.
    const sorted = [...repos].sort((a, b) => b.root.length - a.root.length);
    for (const repo of sorted) {
        const paths: string[] = [];
        for (const change of repo.changes) {
            if (change.kind === 'untracked' || change.submodule) {
                continue;
            }
            const absolute = joinPath(repo.root, change.path);
            const original = change.origPath !== undefined ? joinPath(repo.root, change.origPath) : undefined;
            const hit = selected.some(path => isEqualOrInside(absolute, path) || (original !== undefined && isEqualOrInside(original, path)));
            if (!hit || files.includes(absolute)) {
                continue;
            }
            files.push(absolute);
            paths.push(change.path);
            if (change.kind === 'renamed' && change.origPath !== undefined) {
                paths.push(change.origPath);
            }
            if (change.kind === 'added') {
                addedCount++;
            }
        }
        if (paths.length > 0) {
            groups.push({ repo: repo.root, paths });
        }
    }
    return { groups, files, addedCount };
}
