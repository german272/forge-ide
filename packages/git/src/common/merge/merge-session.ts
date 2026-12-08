import type { GitMergeChunk } from '../git-advanced-protocol.js';
import { MergeText, toMergeText } from './diff3.js';

/*
 * Bookkeeping of the three-pane merge (pure, no DOM / Monaco): which chunk sides were applied or ignored,
 * where every chunk is in the result text while it is edited, navigation, and line mapping between the
 * panes for synchronized scrolling. The result starts as the base text (like WebStorm); the editor widget
 * performs the LineEdits this returns and reports the user's own edits with onResultEdit.
 */

export type MergeSide = 'ours' | 'theirs';
export type MergePane = MergeSide | 'result';
export type MergeSideState = 'pending' | 'applied' | 'ignored';

/** Lines [start, end), 0-based. */
export interface LineRange {
    readonly start: number;
    readonly end: number;
}

export interface MergeChunkState {
    readonly index: number;
    readonly kind: GitMergeChunk['kind'];
    readonly base: LineRange;
    readonly ours: LineRange;
    readonly theirs: LineRange;
    /** Where the chunk is in the result now. */
    readonly result: LineRange;
    readonly oursState: MergeSideState;
    readonly theirsState: MergeSideState;
}

/**
 * Replace result lines [start, end) with `lines`. `finalNewline` (when set) is whether the result ends with
 * a line terminator after the edit; it only matters when the edit reaches the end of the result.
 */
export interface LineEdit {
    readonly start: number;
    readonly end: number;
    readonly lines: readonly string[];
    readonly finalNewline?: boolean;
}

/** Applies a LineEdit to a text. */
export function applyLineEdit(text: MergeText, edit: LineEdit): MergeText {
    const lines = [...text.lines.slice(0, edit.start), ...edit.lines, ...text.lines.slice(edit.end)];
    let finalNewline = text.finalNewline;
    if (lines.length === 0) {
        finalNewline = false;
    } else if (edit.end >= text.lines.length && edit.finalNewline !== undefined) {
        finalNewline = edit.finalNewline;
    }
    return { lines, finalNewline };
}

/** The smallest single replacement turning `before` into `after`: [start, end) of `before` → `text`. */
export function minimalReplace(before: string, after: string): { readonly start: number; readonly end: number; readonly text: string } {
    let prefix = 0;
    const max = Math.min(before.length, after.length);
    while (prefix < max && before.charCodeAt(prefix) === after.charCodeAt(prefix)) {
        prefix++;
    }
    let suffix = 0;
    while (suffix < max - prefix && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) {
        suffix++;
    }
    return { start: prefix, end: before.length - suffix, text: after.substring(prefix, after.length - suffix) };
}

interface MutableChunk {
    readonly index: number;
    readonly kind: GitMergeChunk['kind'];
    readonly base: LineRange;
    readonly ours: LineRange;
    readonly theirs: LineRange;
    result: LineRange;
    oursState: MergeSideState;
    theirsState: MergeSideState;
}

function zeroBased(range: { readonly start: number; readonly end: number }): LineRange {
    return { start: range.start - 1, end: range.end - 1 };
}

function lengthOf(range: LineRange): number {
    return range.end - range.start;
}

export interface MergeSessionInput {
    readonly base?: string;
    readonly ours?: string;
    readonly theirs?: string;
    readonly chunks: readonly GitMergeChunk[];
}

export class MergeSession {

    readonly base: MergeText;
    readonly ours: MergeText;
    readonly theirs: MergeText;
    protected readonly items: MutableChunk[];

    constructor(input: MergeSessionInput) {
        this.base = toMergeText(input.base);
        this.ours = toMergeText(input.ours);
        this.theirs = toMergeText(input.theirs);
        this.items = input.chunks.map((chunk, index) => {
            const relevantOurs = chunk.kind === 'ours' || chunk.kind === 'both-same' || chunk.kind === 'conflict';
            const relevantTheirs = chunk.kind === 'theirs' || chunk.kind === 'both-same' || chunk.kind === 'conflict';
            return {
                index,
                kind: chunk.kind,
                base: zeroBased(chunk.base),
                ours: zeroBased(chunk.ours),
                theirs: zeroBased(chunk.theirs),
                // The result starts as the base.
                result: zeroBased(chunk.base),
                oursState: relevantOurs ? 'pending' : 'ignored',
                theirsState: relevantTheirs ? 'pending' : 'ignored'
            };
        });
    }

    /** The initial result text: the base (WebStorm starts from it, nothing applied). */
    get initialResult(): MergeText {
        return this.base;
    }

    get chunks(): readonly MergeChunkState[] {
        return this.items;
    }

    /** The side changed the chunk (its arrow / × make sense). */
    isRelevant(chunk: MergeChunkState, side: MergeSide): boolean {
        switch (chunk.kind) {
            case 'unchanged': return false;
            case 'conflict':
            case 'both-same': return true;
            default: return chunk.kind === side;
        }
    }

    stateOf(chunk: MergeChunkState, side: MergeSide): MergeSideState {
        return side === 'ours' ? chunk.oursState : chunk.theirsState;
    }

    /** Resolved: some side applied, or every side that changed it was ignored. */
    isResolved(chunk: MergeChunkState): boolean {
        if (chunk.kind === 'unchanged') {
            return true;
        }
        if (chunk.oursState === 'applied' || chunk.theirsState === 'applied') {
            return true;
        }
        return chunk.oursState !== 'pending' && chunk.theirsState !== 'pending';
    }

    canApply(chunk: MergeChunkState, side: MergeSide): boolean {
        if (!this.isRelevant(chunk, side) || this.stateOf(chunk, side) !== 'pending') {
            return false;
        }
        return chunk.kind === 'conflict' || !this.isResolved(chunk);
    }

    canIgnore(chunk: MergeChunkState, side: MergeSide): boolean {
        return this.canApply(chunk, side);
    }

    /** Applying this side appends its lines after the other side's (a conflict whose other side was applied). */
    isAppend(chunk: MergeChunkState, side: MergeSide): boolean {
        return chunk.kind === 'conflict' && this.stateOf(chunk, side === 'ours' ? 'theirs' : 'ours') === 'applied';
    }

    get conflictsLeft(): number {
        return this.items.filter(chunk => chunk.kind === 'conflict' && !this.isResolved(chunk)).length;
    }

    /** Unresolved non-conflicting changes. */
    get changesLeft(): number {
        return this.items.filter(chunk => chunk.kind !== 'conflict' && !this.isResolved(chunk)).length;
    }

    get unresolvedCount(): number {
        return this.items.filter(chunk => !this.isResolved(chunk)).length;
    }

    textOf(side: MergeSide): MergeText {
        return side === 'ours' ? this.ours : this.theirs;
    }

    /** Applies a side of a chunk: replaces the chunk in the result, or appends to the other side's lines. */
    apply(index: number, side: MergeSide): LineEdit | undefined {
        const chunk = this.items[index];
        if (!chunk || !this.canApply(chunk, side)) {
            return undefined;
        }
        const text = this.textOf(side);
        const range = side === 'ours' ? chunk.ours : chunk.theirs;
        const lines = text.lines.slice(range.start, range.end);
        const finalNewline = range.end >= text.lines.length ? text.finalNewline : true;
        const append = this.isAppend(chunk, side);
        const edit: LineEdit = append
            ? { start: chunk.result.end, end: chunk.result.end, lines, finalNewline }
            : { start: chunk.result.start, end: chunk.result.end, lines, finalNewline };
        const delta = lines.length - (edit.end - edit.start);
        chunk.result = { start: chunk.result.start, end: chunk.result.end + delta };
        this.shiftAfter(index, delta);
        if (chunk.kind === 'both-same') {
            chunk.oursState = 'applied';
            chunk.theirsState = 'applied';
        } else if (side === 'ours') {
            chunk.oursState = 'applied';
        } else {
            chunk.theirsState = 'applied';
        }
        return edit;
    }

    /** Moves the chunks after `index` by `delta` result lines. */
    protected shiftAfter(index: number, delta: number): void {
        if (delta === 0) {
            return;
        }
        for (let i = index + 1; i < this.items.length; i++) {
            const range = this.items[i].result;
            this.items[i].result = { start: range.start + delta, end: range.end + delta };
        }
    }

    /** Ignores a side of a chunk (the × button): the result keeps what it has there. */
    ignore(index: number, side: MergeSide): boolean {
        const chunk = this.items[index];
        if (!chunk || !this.canIgnore(chunk, side)) {
            return false;
        }
        if (chunk.kind === 'both-same') {
            chunk.oursState = 'ignored';
            chunk.theirsState = 'ignored';
        } else if (side === 'ours') {
            chunk.oursState = 'ignored';
        } else {
            chunk.theirsState = 'ignored';
        }
        return true;
    }

    /**
     * «Apply All Non-Conflicting Changes» from one side or both. The edits must be performed in the order
     * returned (each is relative to the result after the previous one).
     */
    applyNonConflicting(which: MergeSide | 'all'): LineEdit[] {
        const edits: LineEdit[] = [];
        for (const chunk of this.items) {
            if (chunk.kind === 'conflict' || chunk.kind === 'unchanged' || this.isResolved(chunk)) {
                continue;
            }
            const side: MergeSide = chunk.kind === 'both-same' ? (which === 'theirs' ? 'theirs' : 'ours') : chunk.kind;
            if (which !== 'all' && which !== side) {
                continue;
            }
            const edit = this.apply(chunk.index, side);
            if (edit) {
                edits.push(edit);
            }
        }
        return edits;
    }

    /** Non-conflicting changes that applyNonConflicting(which) would apply. */
    countNonConflicting(which: MergeSide | 'all'): number {
        return this.items.filter(chunk => {
            if (chunk.kind === 'conflict' || chunk.kind === 'unchanged' || this.isResolved(chunk)) {
                return false;
            }
            return which === 'all' || chunk.kind === 'both-same' || chunk.kind === which;
        }).length;
    }

    /**
     * The user edited the result: old lines [startLine, endLine] (0-based, inclusive) became `newLineCount`
     * lines. Chunks after it move; chunks it touches grow or shrink.
     */
    onResultEdit(startLine: number, endLine: number, newLineCount: number): void {
        const oldEnd = endLine + 1;
        const delta = newLineCount - (oldEnd - startLine);
        if (delta === 0) {
            return;
        }
        const map = (line: number): number => {
            if (line <= startLine) {
                return line;
            }
            if (line >= oldEnd) {
                return line + delta;
            }
            return startLine + Math.min(line - startLine, newLineCount);
        };
        for (const chunk of this.items) {
            chunk.result = { start: map(chunk.result.start), end: map(chunk.result.end) };
        }
    }

    /**
     * The next (direction 1) or previous (-1) unresolved chunk from a result line (0-based), wrapping around;
     * undefined when everything is resolved.
     */
    findNext(fromLine: number, direction: 1 | -1): number | undefined {
        const unresolved = this.items.filter(chunk => !this.isResolved(chunk));
        if (unresolved.length === 0) {
            return undefined;
        }
        if (direction === 1) {
            const next = unresolved.find(chunk => chunk.result.start > fromLine);
            return (next ?? unresolved[0]).index;
        }
        const previous = [...unresolved].reverse().find(chunk => chunk.result.start < fromLine);
        return (previous ?? unresolved[unresolved.length - 1]).index;
    }

    rangeOf(chunk: MergeChunkState, pane: MergePane): LineRange {
        return pane === 'ours' ? chunk.ours : pane === 'theirs' ? chunk.theirs : chunk.result;
    }

    /**
     * Maps a (fractional, 0-based) line of one pane to the matching line of another, through the chunk that
     * contains it (proportionally inside changed chunks): synchronized scrolling.
     */
    mapLine(from: MergePane, to: MergePane, line: number): number {
        if (from === to || this.items.length === 0) {
            return line;
        }
        let chunk: MergeChunkState | undefined;
        for (const candidate of this.items) {
            const range = this.rangeOf(candidate, from);
            if (range.start > line) {
                break;
            }
            chunk = candidate;
            if (line < range.end) {
                break;
            }
        }
        if (!chunk) {
            return Math.max(0, line);
        }
        const source = this.rangeOf(chunk, from);
        const target = this.rangeOf(chunk, to);
        if (line >= source.end) {
            // Past the last chunk.
            return target.end + (line - source.end);
        }
        const sourceLength = lengthOf(source);
        const targetLength = lengthOf(target);
        if (sourceLength === 0) {
            return target.start;
        }
        return target.start + (line - source.start) * targetLength / sourceLength;
    }
}
