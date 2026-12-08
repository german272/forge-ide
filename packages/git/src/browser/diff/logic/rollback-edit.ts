import type { GitHunk, GitLineChange } from '../../../common/git-protocol.js';

/**
 * Rollback of one change in an editor: the text edit that puts the base (HEAD) lines back. Applied to the
 * Monaco model as one undoable edit. Pure logic over a minimal document interface.
 */

/** 1-based Monaco-style range plus the replacement text. */
export interface RollbackTextEdit {
    readonly startLine: number;
    readonly startColumn: number;
    readonly endLine: number;
    readonly endColumn: number;
    readonly text: string;
}

export interface RollbackDocument {
    readonly lineCount: number;
    /** Length of a 1-based line without its terminator. */
    lineLength(line: number): number;
    /** The document's line terminator ("\n" or "\r\n"). */
    readonly eol: string;
}

/** The part of a change rollback needs (GitLineChange, or one built from a hunk / a Monaco line change). */
export type RollbackChange = Pick<GitLineChange, 'kind' | 'startLine' | 'lineCount' | 'baseText'>;

export function rollbackEdit(change: RollbackChange, doc: RollbackDocument): RollbackTextEdit | undefined {
    const lineCount = Math.max(1, doc.lineCount);
    const base = change.baseText.join(doc.eol);
    if (change.kind === 'deleted' || change.lineCount <= 0) {
        if (change.baseText.length === 0) {
            return undefined;
        }
        const after = Math.min(Math.max(0, change.startLine), lineCount);
        if (after === 0) {
            return { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1, text: base + doc.eol };
        }
        if (after < lineCount) {
            return { startLine: after + 1, startColumn: 1, endLine: after + 1, endColumn: 1, text: base + doc.eol };
        }
        const column = doc.lineLength(lineCount) + 1;
        return { startLine: lineCount, startColumn: column, endLine: lineCount, endColumn: column, text: doc.eol + base };
    }
    const startLine = Math.min(Math.max(1, change.startLine), lineCount);
    const endLine = Math.min(startLine + change.lineCount - 1, lineCount);
    if (change.kind === 'modified' && change.baseText.length > 0) {
        return { startLine, startColumn: 1, endLine, endColumn: doc.lineLength(endLine) + 1, text: base };
    }
    // Added lines: remove them together with one line terminator.
    if (endLine < lineCount) {
        return { startLine, startColumn: 1, endLine: endLine + 1, endColumn: 1, text: '' };
    }
    if (startLine > 1) {
        return { startLine: startLine - 1, startColumn: doc.lineLength(startLine - 1) + 1, endLine, endColumn: doc.lineLength(endLine) + 1, text: '' };
    }
    return { startLine: 1, startColumn: 1, endLine, endColumn: doc.lineLength(endLine) + 1, text: '' };
}

/** A `git diff -U0` hunk as a change of the working copy (for rollback from the diff editor). */
export function lineChangeOfHunk(hunk: GitHunk): GitLineChange {
    if (hunk.oldLines === 0) {
        return { kind: 'added', startLine: hunk.newStart, lineCount: hunk.newLines, baseText: [], baseStart: hunk.oldStart + 1 };
    }
    if (hunk.newLines === 0) {
        return { kind: 'deleted', startLine: hunk.newStart, lineCount: 0, baseText: hunk.oldText, baseStart: hunk.oldStart };
    }
    return { kind: 'modified', startLine: hunk.newStart, lineCount: hunk.newLines, baseText: hunk.oldText, baseStart: hunk.oldStart };
}

/**
 * A Monaco ILineChange (original / modified line ranges, an empty side has end 0 and start = the line
 * after which) as a change of the modified side, with the base lines taken from the original text.
 */
export function lineChangeOfDiff(
    originalStart: number, originalEnd: number, modifiedStart: number, modifiedEnd: number,
    originalLine: (line: number) => string
): GitLineChange {
    const baseText: string[] = [];
    if (originalEnd > 0) {
        for (let line = originalStart; line <= originalEnd; line++) {
            baseText.push(originalLine(line));
        }
    }
    if (modifiedEnd === 0) {
        return { kind: 'deleted', startLine: modifiedStart, lineCount: 0, baseText, baseStart: originalStart };
    }
    const lineCount = modifiedEnd - modifiedStart + 1;
    if (originalEnd === 0) {
        return { kind: 'added', startLine: modifiedStart, lineCount, baseText: [], baseStart: originalStart + 1 };
    }
    return { kind: 'modified', startLine: modifiedStart, lineCount, baseText, baseStart: originalStart };
}
