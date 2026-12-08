/**
 * Navigation between the changes of a diff (F7 / Shift+F7, the "change 2 of 3" counter). Pure logic over
 * line ranges of the modified (right) side; no Monaco imports.
 */

/** A change in 1-based lines of the modified side, inclusive. A pure deletion is one line: where it shows. */
export interface ChangeRange {
    readonly start: number;
    readonly end: number;
}

/**
 * Converts Monaco's ILineChange modified range: a pure deletion has `modifiedEndLineNumber` 0 and
 * `modifiedStartLineNumber` = the line after which lines were removed (0 = top of the file).
 */
export function changeRangeOf(modifiedStart: number, modifiedEnd: number): ChangeRange {
    if (modifiedEnd < modifiedStart || modifiedEnd === 0) {
        const line = Math.max(1, modifiedStart);
        return { start: line, end: line };
    }
    return { start: Math.max(1, modifiedStart), end: modifiedEnd };
}

/** Index of the change containing `line`, -1 when the line is in no change. */
export function changeIndexAt(changes: readonly ChangeRange[], line: number): number {
    // Few changes per file: a linear scan is fine and keeps unsorted input working.
    return changes.findIndex(change => change.start <= line && line <= change.end);
}

/**
 * Index of the change F7 (direction 1) or Shift+F7 (-1) goes to from `line`, wrapping around;
 * -1 when there are no changes.
 */
export function targetChangeIndex(changes: readonly ChangeRange[], line: number, direction: 1 | -1): number {
    if (changes.length === 0) {
        return -1;
    }
    if (direction === 1) {
        const next = changes.findIndex(change => change.start > line);
        return next >= 0 ? next : 0;
    }
    for (let index = changes.length - 1; index >= 0; index--) {
        if (changes[index].end < line) {
            return index;
        }
    }
    return changes.length - 1;
}

/** Toolbar counter: "Change 2 of 3", "3 changes", "No changes". */
export function changeCounterText(changes: readonly ChangeRange[], line: number): string {
    const total = changes.length;
    if (total === 0) {
        return 'No changes';
    }
    const index = changeIndexAt(changes, line);
    if (index >= 0) {
        return `Change ${index + 1} of ${total}`;
    }
    return total === 1 ? '1 change' : `${total} changes`;
}
