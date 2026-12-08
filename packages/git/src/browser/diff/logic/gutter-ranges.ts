import type { GitLineChange, GitLineChangeKind } from '../../../common/git-protocol.js';

/**
 * Change gutter of a normal editor: GitLineChange (current text vs HEAD) → line decorations, hit testing
 * of a click and the peek position. Pure logic, no Monaco imports.
 */

export interface GutterDecorationSpec {
    readonly kind: GitLineChangeKind;
    /** Index in the change list. */
    readonly changeIndex: number;
    /** 1-based, inclusive. */
    readonly startLine: number;
    readonly endLine: number;
    /** CSS classes for Monaco's `linesDecorationsClassName` (the stable e2e hooks). */
    readonly className: string;
}

export const GUTTER_CLASS = {
    added: 'forge-gutter-added',
    modified: 'forge-gutter-modified',
    deleted: 'forge-gutter-deleted'
} as const;

/** A deletion at the very top of the file: the marker is drawn at the top of line 1, not below it. */
export const GUTTER_DELETED_TOP_CLASS = 'forge-gutter-deleted-top';

/** The lines a change's gutter mark covers (a deletion shows on the line it follows). */
export function gutterLines(change: GitLineChange, lineCount: number): { readonly startLine: number; readonly endLine: number } {
    const maxLine = Math.max(1, lineCount);
    if (change.kind === 'deleted' || change.lineCount <= 0) {
        const line = Math.min(Math.max(1, change.startLine), maxLine);
        return { startLine: line, endLine: line };
    }
    const startLine = Math.min(Math.max(1, change.startLine), maxLine);
    const endLine = Math.min(startLine + change.lineCount - 1, maxLine);
    return { startLine, endLine };
}

export function gutterDecorations(changes: readonly GitLineChange[], lineCount: number): GutterDecorationSpec[] {
    return changes.map((change, changeIndex) => {
        const { startLine, endLine } = gutterLines(change, lineCount);
        let className = `forge-gutter ${GUTTER_CLASS[change.kind]}`;
        if (change.kind === 'deleted' && change.startLine <= 0) {
            className += ` ${GUTTER_DELETED_TOP_CLASS}`;
        }
        return { kind: change.kind, changeIndex, startLine, endLine, className };
    });
}

/**
 * The change whose gutter mark is on `line`, -1 for none. A deletion mark shares its line with the line
 * above; a range change on the same line wins, it covers the whole line.
 */
export function changeIndexAtLine(changes: readonly GitLineChange[], line: number, lineCount: number): number {
    let deletion = -1;
    for (let index = 0; index < changes.length; index++) {
        const { startLine, endLine } = gutterLines(changes[index], lineCount);
        if (startLine <= line && line <= endLine) {
            if (changes[index].kind !== 'deleted') {
                return index;
            }
            deletion = index;
        }
    }
    return deletion;
}

/** The line after which the peek (old lines + buttons) is inserted; 0 = above the first line. */
export function peekAfterLine(change: GitLineChange, lineCount: number): number {
    if (change.kind === 'deleted' || change.lineCount <= 0) {
        return Math.min(Math.max(0, change.startLine), Math.max(1, lineCount));
    }
    return gutterLines(change, lineCount).endLine;
}

/** Previous / next change in the list, wrapping around; -1 for an empty list. */
export function adjacentChangeIndex(count: number, index: number, direction: 1 | -1): number {
    if (count <= 0) {
        return -1;
    }
    return ((index + direction) % count + count) % count;
}

/** "3 lines added", "2 lines changed", "1 line deleted" for the peek title. */
export function describeChange(change: GitLineChange): string {
    const lines = change.kind === 'deleted' ? change.baseText.length : change.lineCount;
    const noun = lines === 1 ? 'line' : 'lines';
    const verb = change.kind === 'added' ? 'added' : change.kind === 'deleted' ? 'deleted' : 'changed';
    return `${lines} ${noun} ${verb}`;
}
