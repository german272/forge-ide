import type { GitMergeChunk } from '../git-advanced-protocol.js';
import { diffLines, LineDiffOp, splitLines } from '../line-diff.js';

/*
 * Three-way merge (diff3) of line texts on top of the Myers diff in line-diff.ts. Pure functions: the
 * backend computes the chunks of GitMergeModel with them, the frontend reuses the text helpers.
 */

/** A text as lines plus whether its last line ends with a line terminator. */
export interface MergeText {
    readonly lines: readonly string[];
    readonly finalNewline: boolean;
}

export const EMPTY_MERGE_TEXT: MergeText = { lines: [], finalNewline: false };

export function toMergeText(text: string | undefined): MergeText {
    if (!text) {
        return EMPTY_MERGE_TEXT;
    }
    const last = text.charCodeAt(text.length - 1);
    return { lines: splitLines(text), finalNewline: last === 10 /* \n */ || last === 13 /* \r */ };
}

export function fromMergeText(text: MergeText, eol: string): string {
    if (text.lines.length === 0) {
        return '';
    }
    return text.lines.join(eol) + (text.finalNewline ? eol : '');
}

/** '\r\n' when the text uses it (first line terminator wins), else '\n'. */
export function detectEol(...texts: (string | undefined)[]): '\n' | '\r\n' {
    for (const text of texts) {
        if (!text) {
            continue;
        }
        const index = text.indexOf('\n');
        if (index >= 0) {
            return index > 0 && text.charCodeAt(index - 1) === 13 ? '\r\n' : '\n';
        }
    }
    return '\n';
}

/**
 * The lines diff3 compares: a last line without a line terminator differs from the same line with one, so
 * «no newline at end of file» changes are merged (and conflict) like any other line change.
 */
function compareKeys(text: MergeText): string[] {
    const keys = text.lines.slice();
    if (!text.finalNewline && keys.length > 0) {
        keys[keys.length - 1] += '\u0000';
    }
    return keys;
}

/** A changed region of one side against the base (0-based, end exclusive). */
export interface SideHunk {
    readonly baseStart: number;
    readonly baseEnd: number;
    readonly sideStart: number;
    readonly sideEnd: number;
}

/** Maximal runs of non-equal ops as hunks. */
export function hunksOfOps(ops: readonly LineDiffOp[]): SideHunk[] {
    const hunks: SideHunk[] = [];
    let base = 0;
    let side = 0;
    let i = 0;
    while (i < ops.length) {
        if (ops[i][0] === 0) {
            base += ops[i][1];
            side += ops[i][1];
            i++;
            continue;
        }
        const baseStart = base;
        const sideStart = side;
        while (i < ops.length && ops[i][0] !== 0) {
            if (ops[i][0] === 1) {
                base += ops[i][1];
            } else {
                side += ops[i][1];
            }
            i++;
        }
        hunks.push({ baseStart, baseEnd: base, sideStart, sideEnd: side });
    }
    return hunks;
}

/**
 * Whether hunk `h` belongs to the group covering base [start, end): overlapping base lines, or an insertion
 * touching the group (two insertions at the same place, or an insertion right at a changed region's edge —
 * the order of the two sides' lines would be a guess). Changes on merely adjacent lines stay separate.
 */
function joinsGroup(start: number, end: number, h: SideHunk): boolean {
    if (h.baseStart < end) {
        return true;
    }
    return h.baseStart === end && (h.baseStart === h.baseEnd || start === end);
}

function sameLines(a: readonly string[], aStart: number, aEnd: number, b: readonly string[], bStart: number, bEnd: number): boolean {
    if (aEnd - aStart !== bEnd - bStart) {
        return false;
    }
    for (let i = 0; i < aEnd - aStart; i++) {
        if (a[aStart + i] !== b[bStart + i]) {
            return false;
        }
    }
    return true;
}

/** diff3 chunks (1-based line numbers, end exclusive) covering all three texts in order. */
export function diff3(base: MergeText, ours: MergeText, theirs: MergeText, maxCost?: number): GitMergeChunk[] {
    const baseKeys = compareKeys(base);
    const oursKeys = compareKeys(ours);
    const theirsKeys = compareKeys(theirs);
    const oursHunks = hunksOfOps(diffLines(baseKeys, oursKeys, maxCost));
    const theirsHunks = hunksOfOps(diffLines(baseKeys, theirsKeys, maxCost));

    const chunks: GitMergeChunk[] = [];
    const push = (kind: GitMergeChunk['kind'], baseStart: number, baseEnd: number, oursStart: number, oursEnd: number,
        theirsStart: number, theirsEnd: number): void => {
        chunks.push({
            kind,
            base: { start: baseStart + 1, end: baseEnd + 1 },
            ours: { start: oursStart + 1, end: oursEnd + 1 },
            theirs: { start: theirsStart + 1, end: theirsEnd + 1 }
        });
    };

    let i = 0;
    let j = 0;
    let basePos = 0;
    // Side line = base line + delta outside of hunks.
    let oursDelta = 0;
    let theirsDelta = 0;
    while (i < oursHunks.length || j < theirsHunks.length) {
        const first = j >= theirsHunks.length || (i < oursHunks.length && oursHunks[i].baseStart <= theirsHunks[j].baseStart)
            ? oursHunks[i] : theirsHunks[j];
        let start = first.baseStart;
        let end = first.baseEnd;
        let oursIn = 0;
        let theirsIn = 0;
        let oursShift = 0;
        let theirsShift = 0;
        let grew = true;
        while (grew) {
            grew = false;
            if (i < oursHunks.length && (oursIn === 0 && oursHunks[i] === first || joinsGroup(start, end, oursHunks[i]))) {
                const h = oursHunks[i++];
                start = Math.min(start, h.baseStart);
                end = Math.max(end, h.baseEnd);
                oursShift += (h.sideEnd - h.sideStart) - (h.baseEnd - h.baseStart);
                oursIn++;
                grew = true;
            }
            if (j < theirsHunks.length && (theirsIn === 0 && theirsHunks[j] === first || joinsGroup(start, end, theirsHunks[j]))) {
                const h = theirsHunks[j++];
                start = Math.min(start, h.baseStart);
                end = Math.max(end, h.baseEnd);
                theirsShift += (h.sideEnd - h.sideStart) - (h.baseEnd - h.baseStart);
                theirsIn++;
                grew = true;
            }
        }
        if (start > basePos) {
            push('unchanged', basePos, start, basePos + oursDelta, start + oursDelta, basePos + theirsDelta, start + theirsDelta);
        }
        const oursStart = start + oursDelta;
        const oursEnd = end + oursDelta + oursShift;
        const theirsStart = start + theirsDelta;
        const theirsEnd = end + theirsDelta + theirsShift;
        let kind: GitMergeChunk['kind'];
        if (oursIn > 0 && theirsIn > 0) {
            kind = sameLines(oursKeys, oursStart, oursEnd, theirsKeys, theirsStart, theirsEnd) ? 'both-same' : 'conflict';
        } else {
            kind = oursIn > 0 ? 'ours' : 'theirs';
        }
        push(kind, start, end, oursStart, oursEnd, theirsStart, theirsEnd);
        oursDelta += oursShift;
        theirsDelta += theirsShift;
        basePos = end;
    }
    if (basePos < base.lines.length) {
        push('unchanged', basePos, base.lines.length, basePos + oursDelta, base.lines.length + oursDelta,
            basePos + theirsDelta, base.lines.length + theirsDelta);
    }
    return chunks;
}

/** diff3 of whole texts (undefined = the side has no file). */
export function diff3Texts(base: string | undefined, ours: string | undefined, theirs: string | undefined, maxCost?: number): GitMergeChunk[] {
    return diff3(toMergeText(base), toMergeText(ours), toMergeText(theirs), maxCost);
}
