import type { GitChangeKind } from '../git-protocol.js';
import type { GitFileHistoryEntry, GitLogCommit } from '../git-advanced-protocol.js';

/**
 * Parser of `git log --follow -z --name-status --format=FILE_HISTORY_FORMAT -- <path>` output into File
 * History entries, and the paging cursor. Pure: no Node / Theia imports.
 *
 * Output shape per commit: RS + fields separated by US + NUL, then (for commits that touch the file) "\n" and
 * the name-status entries, NUL-separated: `M\0path\0`, `R100\0old\0new\0`. Merge commits have no
 * name-status part.
 */

const RS = '\x1e';
const US = '\x1f';

/** %H %h %P %an %ae %at %s, US-separated, each commit introduced by RS. */
export const FILE_HISTORY_FORMAT = '%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s';

const KIND_BY_LETTER: Readonly<Record<string, GitChangeKind>> = {
    M: 'modified',
    A: 'added',
    D: 'deleted',
    R: 'renamed',
    C: 'copied',
    T: 'typechange',
    U: 'conflict'
};

interface NameStatus {
    readonly kind: GitChangeKind;
    readonly path: string;
    readonly origPath?: string;
}

function parseNameStatus(tokens: readonly string[]): NameStatus[] {
    const result: NameStatus[] = [];
    let i = 0;
    while (i < tokens.length) {
        const status = tokens[i++];
        const kind = KIND_BY_LETTER[status.charAt(0)] ?? 'modified';
        if (kind === 'renamed' || kind === 'copied') {
            const origPath = tokens[i++];
            const path = tokens[i++];
            if (path !== undefined && origPath !== undefined) {
                result.push({ kind, path, origPath });
            }
        } else {
            const path = tokens[i++];
            if (path !== undefined) {
                result.push({ kind, path });
            }
        }
    }
    return result;
}

/**
 * Entries of the history, newest first. `path` is the path the history was asked for: every entry's path is
 * tracked backwards through renames (an entry without name-status, e.g. a merge, keeps the current path).
 */
export function parseFileHistory(output: string, path: string): GitFileHistoryEntry[] {
    const entries: GitFileHistoryEntry[] = [];
    let currentPath = path;
    for (const record of output.split(RS)) {
        if (!record) {
            continue;
        }
        const headerEnd = record.indexOf('\0');
        const header = headerEnd < 0 ? record : record.substring(0, headerEnd);
        const fields = header.split(US);
        if (fields.length < 7 || !/^[0-9a-f]{40,64}$/.test(fields[0])) {
            continue;
        }
        const [oid, shortOid, parents, author, authorEmail, time] = fields;
        // The subject is the last field; keep any separator characters inside it.
        const subject = fields.slice(6).join(US);
        const seconds = Number(time);
        const commit: GitLogCommit = {
            oid,
            shortOid,
            parents: parents ? parents.split(' ').filter(Boolean) : [],
            subject,
            author,
            authorEmail,
            date: Number.isFinite(seconds) ? seconds * 1000 : 0,
            refs: []
        };
        const rest = headerEnd < 0 ? '' : record.substring(headerEnd + 1).replace(/^\n/, '');
        const changes = parseNameStatus(rest.split('\0').filter(token => token.length > 0));
        // With --follow there is one change (the followed file); prefer the one matching the tracked path.
        const change = changes.find(c => c.path === currentPath) ?? changes[0];
        if (change) {
            entries.push({ commit, path: change.path, ...(change.origPath !== undefined ? { origPath: change.origPath } : {}), kind: change.kind });
            currentPath = change.origPath ?? change.path;
        } else {
            entries.push({ commit, path: currentPath, kind: 'modified' });
        }
    }
    return entries;
}

/**
 * The cursor is the number of entries already returned. `git log --follow --skip` loses the rename
 * tracking of skipped commits, so a page is read from the start (`-n skip + limit + 1`) and sliced here.
 */
export function encodeHistoryCursor(skip: number): string {
    return `skip:${skip}`;
}

export function decodeHistoryCursor(cursor: string | undefined): number {
    if (!cursor) {
        return 0;
    }
    const match = /^skip:(\d+)$/.exec(cursor);
    if (!match) {
        throw new Error(`Invalid file history cursor: ${cursor}`);
    }
    return Number(match[1]);
}
