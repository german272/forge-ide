import type { GitChange } from './git-protocol.js';
import { MAX_STATUS_ENTRIES } from './git-protocol.js';
import { ParsedStatus, comparePaths, isPathInside } from './status-parser.js';

/**
 * Merges an incremental status (`git status … -- <paths>`) into the last full one: everything the
 * pathspecs cover is replaced by the partial result, the rest is kept. Branch info comes from the partial
 * status (it is computed fresh). Pure.
 */
export function mergeStatus(full: ParsedStatus, partial: ParsedStatus, paths: readonly string[], maxEntries: number = MAX_STATUS_ENTRIES): ParsedStatus {
    const covered = (path: string | undefined): boolean => path !== undefined && paths.some(p => isPathInside(path, p));
    const byPath = new Map<string, GitChange>();
    for (const change of full.changes) {
        if (!covered(change.path) && !covered(change.origPath)) {
            byPath.set(change.path, change);
        }
    }
    for (const change of partial.changes) {
        byPath.set(change.path, change);
    }
    const changes = [...byPath.values()].sort((a, b) => comparePaths(a.path, b.path));
    const ignored = new Set<string>();
    for (const entry of full.ignored) {
        if (!covered(entry)) {
            ignored.add(entry);
        }
    }
    for (const entry of partial.ignored) {
        ignored.add(entry);
    }
    const ignoredList = [...ignored].sort(comparePaths);
    const truncated = full.truncated || changes.length > maxEntries;
    return {
        branch: partial.branch,
        changes: changes.length > maxEntries ? changes.slice(0, maxEntries) : changes,
        ignored: ignoredList.length > maxEntries ? ignoredList.slice(0, maxEntries) : ignoredList,
        truncated
    };
}

/**
 * Paths for an incremental status: the requested ones plus the other side of any rename they touch
 * (git reports a staged rename only when both paths are in the pathspec).
 */
export function expandRenamePaths(full: ParsedStatus | undefined, paths: readonly string[]): string[] {
    const result = new Set(paths);
    if (full) {
        for (const change of full.changes) {
            if (change.origPath !== undefined) {
                if (paths.some(p => isPathInside(change.path, p) || isPathInside(change.origPath!, p))) {
                    result.add(change.path);
                    result.add(change.origPath);
                }
            }
        }
    }
    return [...result];
}

/** Content key of a status, to skip publishing a result identical to the previous one. */
export function statusKey(status: ParsedStatus, operation: string | undefined): string {
    return JSON.stringify([status.branch, status.changes, status.ignored, status.truncated, operation ?? null]);
}
