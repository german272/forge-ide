import type { GitBlame, GitBlameCommit } from '../git-advanced-protocol.js';

/**
 * Parser of `git blame --porcelain` output into the compact GitBlame (distinct commits + a commit index per
 * line). Pure: no Node / Theia imports.
 *
 * Porcelain format: every line of the file is a group
 *   <oid> <orig-line> <final-line> [<lines-in-group>]
 *   <key> <value>     (author, author-mail, author-time, summary, previous, boundary, filename…; only the
 *   …                  first time a commit appears in the output)
 *   \t<line content>
 */

/** The id git uses for lines that are not committed yet (working tree / `--contents`). */
export const UNCOMMITTED_OID_PATTERN = /^0+$/;
export const NOT_COMMITTED_YET = 'Not Committed Yet';

const HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)(?: (\d+))?$/;

interface CommitDraft {
    oid: string;
    author: string;
    authorEmail: string;
    date: number;
    subject: string;
}

function stripMail(value: string): string {
    return value.startsWith('<') && value.endsWith('>') ? value.substring(1, value.length - 1) : value;
}

function toCommit(draft: CommitDraft, now: number): GitBlameCommit {
    const uncommitted = UNCOMMITTED_OID_PATTERN.test(draft.oid);
    return uncommitted
        ? { oid: draft.oid, shortOid: draft.oid.substring(0, 7), author: NOT_COMMITTED_YET, authorEmail: '', date: draft.date || now, subject: '', uncommitted: true }
        : { oid: draft.oid, shortOid: draft.oid.substring(0, 7), author: draft.author, authorEmail: draft.authorEmail, date: draft.date, subject: draft.subject, uncommitted: false };
}

/**
 * Parses porcelain blame output. `now` dates uncommitted lines that carry no time. Lines git did not
 * report (should not happen) point at an uncommitted pseudo commit.
 */
export function parseBlamePorcelain(output: string, repo: string, path: string, now: number = Date.now()): GitBlame {
    const drafts: CommitDraft[] = [];
    const indexByOid = new Map<string, number>();
    const lines: number[] = [];
    let current: CommitDraft | undefined;
    let currentIndex = -1;
    let finalLine = 0;
    let maxLine = 0;

    const rows = output.split('\n');
    for (const row of rows) {
        if (row.startsWith('\t')) {
            // Line content: ends the group.
            if (current && finalLine > 0) {
                lines[finalLine - 1] = currentIndex;
                maxLine = Math.max(maxLine, finalLine);
            }
            current = undefined;
            continue;
        }
        if (!current) {
            const header = HEADER.exec(row);
            if (!header) {
                continue;
            }
            const oid = header[1];
            finalLine = Number(header[3]);
            let index = indexByOid.get(oid);
            if (index === undefined) {
                index = drafts.length;
                indexByOid.set(oid, index);
                drafts.push({ oid, author: '', authorEmail: '', date: 0, subject: '' });
            }
            current = drafts[index];
            currentIndex = index;
            continue;
        }
        const space = row.indexOf(' ');
        const key = space < 0 ? row : row.substring(0, space);
        const value = space < 0 ? '' : row.substring(space + 1);
        switch (key) {
            case 'author':
                current.author = value;
                break;
            case 'author-mail':
                current.authorEmail = stripMail(value);
                break;
            case 'author-time': {
                const seconds = Number(value);
                current.date = Number.isFinite(seconds) ? seconds * 1000 : 0;
                break;
            }
            case 'summary':
                current.subject = value;
                break;
            default:
                break;
        }
    }

    const commits = drafts.map(draft => toCommit(draft, now));
    let missing = -1;
    for (let i = 0; i < maxLine; i++) {
        if (lines[i] === undefined) {
            if (missing < 0) {
                missing = commits.length;
                commits.push(uncommittedCommit(now));
            }
            lines[i] = missing;
        }
    }
    return { repo, path, commits, lines };
}

export function uncommittedCommit(now: number = Date.now()): GitBlameCommit {
    const oid = '0'.repeat(40);
    return { oid, shortOid: oid.substring(0, 7), author: NOT_COMMITTED_YET, authorEmail: '', date: now, subject: '', uncommitted: true };
}

/** Number of lines git counts in a text (a trailing newline does not start another line). */
export function gitLineCount(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    let count = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
        count++;
    }
    return text.endsWith('\n') ? count - 1 : count;
}

/** The blame of a file git knows nothing about (untracked, no commits yet): every line uncommitted. */
export function allUncommittedBlame(repo: string, path: string, lineCount: number, now: number = Date.now()): GitBlame {
    return { repo, path, commits: lineCount > 0 ? [uncommittedCommit(now)] : [], lines: new Array<number>(lineCount).fill(0) };
}
