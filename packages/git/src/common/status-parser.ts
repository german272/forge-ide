import type { GitBranchState, GitChange, GitChangeKind } from './git-protocol.js';
import { MAX_STATUS_ENTRIES } from './git-protocol.js';

/**
 * Parsed `git status --porcelain=v2 -z --branch` output, before the backend adds repo, operation and
 * generation. Pure: shared by the backend (status, incremental merge) and unit tests.
 */
export interface ParsedStatus {
    readonly branch: GitBranchState;
    /** Sorted by path. */
    readonly changes: readonly GitChange[];
    /** Sorted; folders end with '/'. */
    readonly ignored: readonly string[];
    readonly truncated: boolean;
}

export const EMPTY_BRANCH_STATE: GitBranchState = { head: undefined, oid: undefined, detached: false, ahead: 0, behind: 0 };

/** Text after the first `count` space-separated fields (paths may contain spaces). */
function afterFields(record: string, count: number): string | undefined {
    let index = -1;
    for (let field = 0; field < count; field++) {
        index = record.indexOf(' ', index + 1);
        if (index < 0) {
            return undefined;
        }
    }
    return record.substring(index + 1);
}

/** Change kind of an ordinary ('1') record. */
export function kindOfXY(xy: string): GitChangeKind {
    const x = xy.charAt(0);
    const y = xy.charAt(1);
    if (x === 'A') {
        return 'added';
    }
    if (x === 'D' || y === 'D') {
        return 'deleted';
    }
    if (x === 'T' || y === 'T') {
        return 'typechange';
    }
    return 'modified';
}

function change(path: string, kind: GitChangeKind, xy: string, sub: string | undefined, origPath?: string): GitChange {
    const result: { -readonly [K in keyof GitChange]: GitChange[K] } = {
        path,
        kind,
        xy,
        staged: xy.charAt(0) !== '.' && xy.charAt(0) !== '?',
        unstaged: xy.charAt(1) !== '.'
    };
    if (origPath !== undefined) {
        result.origPath = origPath;
    }
    if (sub !== undefined && sub.charAt(0) === 'S') {
        result.submodule = true;
    }
    return result;
}

export function comparePaths(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Parses porcelain v2 (`-z`) output; caps the change list at `maxEntries` (truncated = true). */
export function parseStatusV2(output: string, maxEntries: number = MAX_STATUS_ENTRIES): ParsedStatus {
    const records = output.split('\0');
    let head: string | undefined;
    let oid: string | undefined;
    let detached = false;
    let upstream: string | undefined;
    let ahead = 0;
    let behind = 0;
    const changes: GitChange[] = [];
    const ignored: string[] = [];
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        if (!record) {
            continue;
        }
        switch (record.charAt(0)) {
            case '#': {
                const [, key, ...rest] = record.split(' ');
                const value = rest.join(' ');
                if (key === 'branch.oid') {
                    oid = value === '(initial)' ? undefined : value;
                } else if (key === 'branch.head') {
                    if (value === '(detached)') {
                        detached = true;
                        head = undefined;
                    } else {
                        head = value;
                    }
                } else if (key === 'branch.upstream') {
                    upstream = value;
                } else if (key === 'branch.ab') {
                    const match = /^\+(\d+) -(\d+)$/.exec(value);
                    if (match) {
                        ahead = Number(match[1]);
                        behind = Number(match[2]);
                    }
                }
                break;
            }
            case '1': {
                const path = afterFields(record, 8);
                if (path) {
                    const xy = record.substring(2, 4);
                    changes.push(change(path, kindOfXY(xy), xy, record.split(' ', 3)[2]));
                }
                break;
            }
            case '2': {
                const path = afterFields(record, 9);
                const origPath = records[index + 1];
                index++; // The next record is the original path.
                if (path) {
                    const xy = record.substring(2, 4);
                    const score = record.split(' ', 9)[8] ?? '';
                    const kind: GitChangeKind = score.startsWith('C') ? 'copied' : 'renamed';
                    changes.push(change(path, kind, xy, record.split(' ', 3)[2], origPath));
                }
                break;
            }
            case 'u': {
                const path = afterFields(record, 10);
                if (path) {
                    changes.push(change(path, 'conflict', record.substring(2, 4), record.split(' ', 3)[2]));
                }
                break;
            }
            case '?':
                changes.push(change(record.substring(2), 'untracked', '??', undefined));
                break;
            case '!':
                ignored.push(record.substring(2));
                break;
            default:
                break;
        }
    }
    changes.sort((a, b) => comparePaths(a.path, b.path));
    ignored.sort(comparePaths);
    const truncated = changes.length > maxEntries;
    const branch: GitBranchState = upstream !== undefined
        ? { head, oid, detached, upstream, ahead, behind }
        : { head, oid, detached, ahead: 0, behind: 0 };
    return {
        branch,
        changes: truncated ? changes.slice(0, maxEntries) : changes,
        ignored: ignored.length > maxEntries ? ignored.slice(0, maxEntries) : ignored,
        truncated
    };
}

/** true when `path` is `prefix` itself or inside it ('/'-separated; a trailing '/' on either is ignored). */
export function isPathInside(path: string, prefix: string): boolean {
    const p = stripSlash(path);
    const q = stripSlash(prefix);
    if (q === '') {
        return true;
    }
    return p === q || p.startsWith(`${q}/`);
}

export function stripSlash(path: string): string {
    return path.endsWith('/') ? path.substring(0, path.length - 1) : path;
}

/** Drops changes and ignored entries at or inside the given folders (nested repositories). */
export function excludeFolders(status: ParsedStatus, folders: readonly string[]): ParsedStatus {
    if (folders.length === 0) {
        return status;
    }
    const outside = (path: string): boolean => !folders.some(folder => isPathInside(path, folder));
    const changes = status.changes.filter(c => outside(c.path));
    const ignored = status.ignored.filter(outside);
    if (changes.length === status.changes.length && ignored.length === status.ignored.length) {
        return status;
    }
    return { ...status, changes, ignored };
}
