/**
 * File statuses for tree colours, parsed from `git status --porcelain=v2 -z --ignored=matching`.
 * Stage 2 runs git itself (see the node GitStatusRunner); stage 5 replaces the source with the
 * real GitService but keeps these types.
 */

export type GitFileStatus = 'modified' | 'added' | 'untracked' | 'ignored' | 'conflict' | 'deleted' | 'renamed';

export interface GitStatusEntry {
    /** Path relative to the project root, without a trailing slash; '' for the root itself. */
    readonly path: string;
    readonly status: GitFileStatus;
    /** Git reports untracked and ignored folders as one entry ("dir/"): it covers everything inside. */
    readonly isDir?: boolean;
}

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

function statusOfXY(xy: string): GitFileStatus {
    const index = xy.charAt(0);
    const worktree = xy.charAt(1);
    if (index === 'A') {
        return 'added';
    }
    if (index === 'D' || worktree === 'D') {
        return 'deleted';
    }
    return 'modified';
}

/**
 * Parses porcelain v2 output (NUL-separated). `prefix` is the project root relative to the
 * repository root ("packages/app/" or ""): git paths are repository-relative, entries outside the
 * project are dropped.
 */
export function parsePorcelainV2(output: string, prefix = ''): GitStatusEntry[] {
    const normalizedPrefix = prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix;
    const records = output.split('\0');
    const entries: GitStatusEntry[] = [];
    const push = (rawPath: string | undefined, status: GitFileStatus): void => {
        if (!rawPath) {
            return;
        }
        const isDir = rawPath.endsWith('/');
        const repoPath = isDir ? rawPath.substring(0, rawPath.length - 1) : rawPath;
        if (normalizedPrefix) {
            if (isDir && normalizedPrefix.startsWith(`${repoPath}/`)) {
                // A folder entry that contains the whole project (e.g. the project is ignored).
                entries.push({ path: '', status, isDir: true });
                return;
            }
            if (!repoPath.startsWith(normalizedPrefix)) {
                return;
            }
        }
        const path = repoPath.substring(normalizedPrefix.length);
        entries.push(isDir ? { path, status, isDir } : { path, status });
    };
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        if (!record) {
            continue;
        }
        switch (record.charAt(0)) {
            case '1':
                push(afterFields(record, 8), statusOfXY(record.substring(2, 4)));
                break;
            case '2':
                push(afterFields(record, 9), 'renamed');
                index++; // The next record is the original path.
                break;
            case 'u':
                push(afterFields(record, 10), 'conflict');
                break;
            case '?':
                push(record.substring(2), 'untracked');
                break;
            case '!':
                push(record.substring(2), 'ignored');
                break;
            default:
                // '#' headers and anything unknown.
                break;
        }
    }
    return entries;
}

/** Status lookup for tree rows: exact entries first, then untracked/ignored folders above the path. */
export class GitStatusIndex {

    static readonly EMPTY = new GitStatusIndex([]);

    protected readonly files = new Map<string, GitFileStatus>();
    protected readonly folders = new Map<string, GitFileStatus>();

    constructor(entries: readonly GitStatusEntry[]) {
        for (const entry of entries) {
            (entry.isDir ? this.folders : this.files).set(entry.path, entry.status);
        }
    }

    get isEmpty(): boolean {
        return this.files.size === 0 && this.folders.size === 0;
    }

    get(path: string): GitFileStatus | undefined {
        const exact = this.files.get(path);
        if (exact) {
            return exact;
        }
        if (this.folders.size === 0) {
            return undefined;
        }
        let current = path;
        while (true) {
            const status = this.folders.get(current);
            if (status) {
                return status;
            }
            if (current === '') {
                return undefined;
            }
            const slash = current.lastIndexOf('/');
            current = slash < 0 ? '' : current.substring(0, slash);
        }
    }
}

/** Colour group of a status (CSS class suffix): JetBrains colours modified blue, new green, ignored grey, conflicts red. */
export function gitStatusColor(status: GitFileStatus | undefined): 'modified' | 'added' | 'ignored' | 'conflict' | undefined {
    switch (status) {
        case 'modified':
        case 'renamed':
            return 'modified';
        case 'added':
        case 'untracked':
            return 'added';
        case 'ignored':
            return 'ignored';
        case 'conflict':
            return 'conflict';
        default:
            return undefined;
    }
}
