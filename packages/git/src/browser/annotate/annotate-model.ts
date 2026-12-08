import type { GitBlameCommit, GitFileHistoryEntry } from '../../common/git-advanced-protocol.js';
import type { GitOpenDiffArgs } from '../git-frontend-api.js';

/**
 * Pure logic of Annotate and File History (no Theia / Monaco / DOM imports, unit-tested in plain mocha):
 * blocks of consecutive lines of one commit, age levels, labels, hover text, diff arguments.
 */

/** Tint levels of the annotation column: 0 = oldest (faint) … AGE_LEVELS - 1 = newest (strongest). */
export const AGE_LEVELS = 5;
/** The empty tree: the left side of the diff of a root commit (no file there). */
export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** Widest author column, in characters (longer names are cut with an ellipsis by CSS). */
export const MAX_AUTHOR_CHARS = 18;
const DATE_CHARS = 10;

/** Consecutive lines of one commit, 1-based inclusive. */
export interface AnnotationBlock {
    readonly startLine: number;
    readonly endLine: number;
    readonly commit: number;
}

/** Blocks of `lines` (index per line, see GitBlame.lines), cut at `lineCount` lines. */
export function annotationBlocks(lines: readonly number[], lineCount: number = lines.length): AnnotationBlock[] {
    const blocks: AnnotationBlock[] = [];
    const end = Math.min(lines.length, lineCount);
    let start = 0;
    for (let i = 1; i <= end; i++) {
        if (i === end || lines[i] !== lines[start]) {
            blocks.push({ startLine: start + 1, endLine: i, commit: lines[start] });
            start = i;
        }
    }
    return blocks;
}

/**
 * Age level per commit by rank of its date among the committed ones (newer = higher); uncommitted = -1.
 * A single commit gets the middle level.
 */
export function ageLevels(commits: readonly GitBlameCommit[], levels: number = AGE_LEVELS): number[] {
    const committed = commits.map((commit, index) => ({ commit, index })).filter(entry => !entry.commit.uncommitted);
    const dates = [...new Set(committed.map(entry => entry.commit.date))].sort((a, b) => a - b);
    const rank = new Map(dates.map((date, index) => [date, index]));
    return commits.map(commit => {
        if (commit.uncommitted) {
            return -1;
        }
        if (dates.length === 1) {
            return Math.floor(levels / 2);
        }
        const r = rank.get(commit.date) ?? 0;
        return Math.round(r / (dates.length - 1) * (levels - 1));
    });
}

function pad(value: number): string {
    return value < 10 ? `0${value}` : String(value);
}

/** "2024-01-31" (local time). */
export function formatDate(time: number): string {
    const date = new Date(time);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "2024-01-31 14:05" (local time). */
export function formatDateTime(time: number): string {
    const date = new Date(time);
    return `${formatDate(time)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Width of the annotation column in characters (author + date + gaps), excluding the line number. */
export function annotationChars(commits: readonly GitBlameCommit[]): number {
    let author = 0;
    for (const commit of commits) {
        if (!commit.uncommitted) {
            author = Math.max(author, commit.author.length);
        }
    }
    return Math.min(Math.max(author, 4), MAX_AUTHOR_CHARS) + 1 + DATE_CHARS + 2;
}

/** Line number column chars (Monaco's lineNumbersMinChars) with the annotation in front of the number. */
export function lineNumberChars(annotation: number, lineCount: number): number {
    return annotation + Math.max(String(lineCount).length, 2) + 1;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' };

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);
}

export function escapeMarkdown(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, '\\$&');
}

/** Hover of an annotated line (markdown). */
export function commitHoverMarkdown(commit: GitBlameCommit): string {
    if (commit.uncommitted) {
        return '*Not Committed Yet*';
    }
    const email = commit.authorEmail ? ` \\<${escapeMarkdown(commit.authorEmail)}\\>` : '';
    return [
        `**${escapeMarkdown(commit.shortOid)}** ${escapeMarkdown(commit.author)}${email}, ${escapeMarkdown(formatDateTime(commit.date))}`,
        escapeMarkdown(commit.subject),
        '*Click the annotation to show the commit in the Log*'
    ].join('\n\n');
}

/** Inner HTML of a line number cell: the annotation (only on the first line of a block) and the number. */
export function lineNumberHtml(lineNumber: number, commit: GitBlameCommit | undefined, showLabel: boolean): string {
    const label = commit && showLabel && !commit.uncommitted
        ? `<span class="forge-annotate-author">${escapeHtml(commit.author)}</span><span class="forge-annotate-date">${formatDate(commit.date)}</span>`
        : '';
    return `<span class="forge-annotate-text">${label}</span><span class="forge-annotate-number">${lineNumber}</span>`;
}

/** Arguments of the File History entry commands (diff, show in Log, open revision). */
export interface FileHistoryEntryArgs {
    readonly repo: string;
    readonly oid: string;
    /** First parent (undefined for a root commit). */
    readonly parent?: string;
    /** Path of the file in this commit. */
    readonly path: string;
    /** Path in the parent (renames). */
    readonly origPath?: string;
}

export function historyEntryArgs(repo: string, entry: GitFileHistoryEntry): FileHistoryEntryArgs {
    return {
        repo,
        oid: entry.commit.oid,
        path: entry.path,
        ...(entry.commit.parents[0] ? { parent: entry.commit.parents[0] } : {}),
        ...(entry.origPath ? { origPath: entry.origPath } : {})
    };
}

/** Diff of a history entry: its parent (the empty tree for a root commit: no file there) ↔ the commit. */
export function historyDiffArgs(args: FileHistoryEntryArgs): GitOpenDiffArgs {
    return {
        repo: args.repo,
        path: args.path,
        ...(args.origPath && args.origPath !== args.path ? { origPath: args.origPath } : {}),
        left: args.parent ?? EMPTY_TREE_OID,
        right: args.oid
    };
}

/** "a.ts" from "src/a.ts". */
export function baseName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}
