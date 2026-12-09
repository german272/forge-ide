/**
 * The WebStorm look of diff editors, pure part (no Monaco imports, unit-tested): what kind each change is,
 * which lines and words get which colour, and the curved ribbons between the two sides.
 *
 * WebStorm colours: a changed block is blue on both sides with its changed words brighter, an added block
 * green, a deleted block grey; never red.
 */

/** Monaco's ILineChange / ICharChange: 1-based lines, inclusive ends; an end of 0 means an empty side. */
export interface LineChangeLike {
    readonly originalStartLineNumber: number;
    readonly originalEndLineNumber: number;
    readonly modifiedStartLineNumber: number;
    readonly modifiedEndLineNumber: number;
    readonly charChanges?: readonly CharChangeLike[];
}

export interface CharChangeLike {
    readonly originalStartLineNumber: number;
    readonly originalStartColumn: number;
    readonly originalEndLineNumber: number;
    readonly originalEndColumn: number;
    readonly modifiedStartLineNumber: number;
    readonly modifiedStartColumn: number;
    readonly modifiedEndLineNumber: number;
    readonly modifiedEndColumn: number;
}

export type DiffChangeKind = 'modified' | 'added' | 'deleted';

export function changeKind(change: LineChangeLike): DiffChangeKind {
    if (change.originalEndLineNumber === 0) {
        return 'added';
    }
    if (change.modifiedEndLineNumber === 0) {
        return 'deleted';
    }
    return 'modified';
}

/** A whole-line block, or (word) a character range inside a changed block. */
export interface LookDecoration {
    readonly kind: DiffChangeKind;
    readonly word: boolean;
    readonly startLine: number;
    readonly startColumn: number;
    readonly endLine: number;
    readonly endColumn: number;
}

export interface LookDecorations {
    readonly original: readonly LookDecoration[];
    readonly modified: readonly LookDecoration[];
}

function block(kind: DiffChangeKind, start: number, end: number): LookDecoration {
    return { kind, word: false, startLine: start, startColumn: 1, endLine: end, endColumn: 1 };
}

function word(startLine: number, startColumn: number, endLine: number, endColumn: number): LookDecoration | undefined {
    const empty = endLine === 0 || (startLine === endLine && startColumn === endColumn);
    return empty ? undefined : { kind: 'modified', word: true, startLine, startColumn, endLine, endColumn };
}

/** Line blocks on both sides; changed words only inside changed (blue) blocks, as WebStorm does. */
export function lookDecorations(changes: readonly LineChangeLike[]): LookDecorations {
    const original: LookDecoration[] = [];
    const modified: LookDecoration[] = [];
    for (const change of changes) {
        const kind = changeKind(change);
        if (kind !== 'added') {
            original.push(block(kind, change.originalStartLineNumber, change.originalEndLineNumber));
        }
        if (kind !== 'deleted') {
            modified.push(block(kind, change.modifiedStartLineNumber, change.modifiedEndLineNumber));
        }
        if (kind !== 'modified') {
            continue;
        }
        for (const char of change.charChanges ?? []) {
            const left = word(char.originalStartLineNumber, char.originalStartColumn, char.originalEndLineNumber, char.originalEndColumn);
            const right = word(char.modifiedStartLineNumber, char.modifiedStartColumn, char.modifiedEndLineNumber, char.modifiedEndColumn);
            if (left) {
                original.push(left);
            }
            if (right) {
                modified.push(right);
            }
        }
    }
    return { original, modified };
}

/** Pixel geometry of one side, relative to the top of the visible area (scroll applied). */
export interface SideGeometry {
    /** Top of the line, without the view zones above it. */
    top(line: number): number;
    /** Bottom of the line, without the view zones below it. */
    bottom(line: number): number;
}

/** A ribbon: the block's span on the left side and on the right side, in pixels. */
export interface Ribbon {
    readonly kind: DiffChangeKind;
    readonly leftTop: number;
    readonly leftBottom: number;
    readonly rightTop: number;
    readonly rightBottom: number;
}

/** The pixel span of one side of a change; an empty side is a line between two lines. */
function span(start: number, end: number, side: SideGeometry): [number, number] {
    if (end === 0) {
        // Empty: the change sits after line `start` (0 = before the first line).
        const y = start === 0 ? side.top(1) : side.bottom(start);
        return [y, y];
    }
    return [side.top(start), side.bottom(end)];
}

/** Ribbons of the changes that cross the visible height (0..height), in change order. */
export function ribbons(changes: readonly LineChangeLike[], left: SideGeometry, right: SideGeometry, height: number): Ribbon[] {
    const result: Ribbon[] = [];
    for (const change of changes) {
        const [leftTop, leftBottom] = span(change.originalStartLineNumber, change.originalEndLineNumber, left);
        const [rightTop, rightBottom] = span(change.modifiedStartLineNumber, change.modifiedEndLineNumber, right);
        if (Math.max(leftBottom, rightBottom) < 0 || Math.min(leftTop, rightTop) > height) {
            continue;
        }
        result.push({ kind: changeKind(change), leftTop, leftBottom, rightTop, rightBottom });
    }
    return result;
}

function round(value: number): string {
    return String(Math.round(value * 10) / 10);
}

/**
 * SVG path of a ribbon `width` px wide: two cubic curves (top and bottom edge) that leave each side
 * horizontally. An empty side still gets a 1 px edge so the ribbon stays visible.
 */
export function ribbonPath(ribbon: Ribbon, width: number): string {
    const leftBottom = Math.max(ribbon.leftBottom, ribbon.leftTop + 1);
    const rightBottom = Math.max(ribbon.rightBottom, ribbon.rightTop + 1);
    const middle = round(width / 2);
    const w = round(width);
    return `M0,${round(ribbon.leftTop)}`
        + ` C${middle},${round(ribbon.leftTop)} ${middle},${round(ribbon.rightTop)} ${w},${round(ribbon.rightTop)}`
        + ` L${w},${round(rightBottom)}`
        + ` C${middle},${round(rightBottom)} ${middle},${round(leftBottom)} 0,${round(leftBottom)} Z`;
}
