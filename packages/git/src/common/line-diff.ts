import type { GitLineChange } from './git-protocol.js';

/*
 * Line diff for the change gutter: Myers' O(ND) algorithm in linear space (middle snake, as in
 * diff-match-patch's bisect), on lines mapped to integer ids.
 *
 * Every function here is self-contained (no module constants, no imports at runtime): the backend
 * serializes them with Function.prototype.toString() into a worker thread for files over LARGE_DIFF_BYTES
 * (the backend is one esbuild bundle, so there is no separate worker file to load). See LINE_DIFF_FUNCTIONS.
 */

/** Edit operations: [kind, count] with kind 0 = equal, 1 = delete (base only), 2 = insert (current only). */
export type LineDiffOp = [0 | 1 | 2, number];

/** Splits text into lines; "\r\n", "\n" and "\r" end lines; a final line terminator does not start a new line. */
export function splitLines(text: string): string[] {
    if (text.length === 0) {
        return [];
    }
    const lines = text.split(/\r\n|\r|\n/);
    if (lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
}

function pushOp(ops: LineDiffOp[], kind: 0 | 1 | 2, count: number): void {
    if (count <= 0) {
        return;
    }
    const last = ops.length > 0 ? ops[ops.length - 1] : undefined;
    if (last !== undefined && last[0] === kind) {
        last[1] += count;
    } else {
        ops.push([kind, count]);
    }
}

/**
 * Diff of a[aStart, aEnd) and b[bStart, bEnd); appends ops. `budget.cost` limits the total edit distance
 * explored: past it, a sub-problem becomes one replace block (still a correct, if coarser, diff).
 */
function diffRange(a: Int32Array, aStart: number, aEnd: number, b: Int32Array, bStart: number, bEnd: number, ops: LineDiffOp[], budget: { cost: number }): void {
    // Common prefix and suffix.
    let prefix = 0;
    while (aStart + prefix < aEnd && bStart + prefix < bEnd && a[aStart + prefix] === b[bStart + prefix]) {
        prefix++;
    }
    let suffix = 0;
    while (aEnd - suffix > aStart + prefix && bEnd - suffix > bStart + prefix && a[aEnd - suffix - 1] === b[bEnd - suffix - 1]) {
        suffix++;
    }
    pushOp(ops, 0, prefix);
    const as = aStart + prefix;
    const ae = aEnd - suffix;
    const bs = bStart + prefix;
    const be = bEnd - suffix;
    if (as === ae) {
        pushOp(ops, 2, be - bs);
    } else if (bs === be) {
        pushOp(ops, 1, ae - as);
    } else {
        diffBisect(a, as, ae, b, bs, be, ops, budget);
    }
    pushOp(ops, 0, suffix);
}

function diffBisect(a: Int32Array, aStart: number, aEnd: number, b: Int32Array, bStart: number, bEnd: number, ops: LineDiffOp[], budget: { cost: number }): void {
    const n = aEnd - aStart;
    const m = bEnd - bStart;
    const maxD = Math.ceil((n + m) / 2);
    const offset = maxD;
    const size = 2 * maxD + 2;
    const v1 = new Int32Array(size).fill(-1);
    const v2 = new Int32Array(size).fill(-1);
    v1[offset + 1] = 0;
    v2[offset + 1] = 0;
    const delta = n - m;
    const front = (delta & 1) !== 0;
    let k1start = 0;
    let k1end = 0;
    let k2start = 0;
    let k2end = 0;
    for (let d = 0; d < maxD; d++) {
        if (budget.cost <= 0) {
            break;
        }
        budget.cost -= d + 1;
        for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
            const k1o = offset + k1;
            let x1: number;
            if (k1 === -d || (k1 !== d && v1[k1o - 1] < v1[k1o + 1])) {
                x1 = v1[k1o + 1];
            } else {
                x1 = v1[k1o - 1] + 1;
            }
            let y1 = x1 - k1;
            while (x1 < n && y1 < m && a[aStart + x1] === b[bStart + y1]) {
                x1++;
                y1++;
            }
            v1[k1o] = x1;
            if (x1 > n) {
                k1end += 2;
            } else if (y1 > m) {
                k1start += 2;
            } else if (front) {
                const k2o = offset + delta - k1;
                if (k2o >= 0 && k2o < size && v2[k2o] !== -1) {
                    const x2 = n - v2[k2o];
                    if (x1 >= x2) {
                        diffRange(a, aStart, aStart + x1, b, bStart, bStart + y1, ops, budget);
                        diffRange(a, aStart + x1, aEnd, b, bStart + y1, bEnd, ops, budget);
                        return;
                    }
                }
            }
        }
        for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
            const k2o = offset + k2;
            let x2: number;
            if (k2 === -d || (k2 !== d && v2[k2o - 1] < v2[k2o + 1])) {
                x2 = v2[k2o + 1];
            } else {
                x2 = v2[k2o - 1] + 1;
            }
            let y2 = x2 - k2;
            while (x2 < n && y2 < m && a[aEnd - x2 - 1] === b[bEnd - y2 - 1]) {
                x2++;
                y2++;
            }
            v2[k2o] = x2;
            if (x2 > n) {
                k2end += 2;
            } else if (y2 > m) {
                k2start += 2;
            } else if (!front) {
                const k1o = offset + delta - k2;
                if (k1o >= 0 && k1o < size && v1[k1o] !== -1) {
                    const x1 = v1[k1o];
                    const y1 = offset + x1 - k1o;
                    if (x1 >= n - x2) {
                        diffRange(a, aStart, aStart + x1, b, bStart, bStart + y1, ops, budget);
                        diffRange(a, aStart + x1, aEnd, b, bStart + y1, bEnd, ops, budget);
                        return;
                    }
                }
            }
        }
    }
    // No overlap found within the budget: one replace block.
    pushOp(ops, 1, n);
    pushOp(ops, 2, m);
}

/** Myers diff of two line arrays. `maxCost` bounds the work on pathological inputs (coarser result past it). */
export function diffLines(base: readonly string[], current: readonly string[], maxCost?: number): LineDiffOp[] {
    const ids = new Map<string, number>();
    const a = new Int32Array(base.length);
    const b = new Int32Array(current.length);
    for (let i = 0; i < base.length; i++) {
        let id = ids.get(base[i]);
        if (id === undefined) {
            id = ids.size;
            ids.set(base[i], id);
        }
        a[i] = id;
    }
    for (let i = 0; i < current.length; i++) {
        let id = ids.get(current[i]);
        if (id === undefined) {
            id = ids.size;
            ids.set(current[i], id);
        }
        b[i] = id;
    }
    const ops: LineDiffOp[] = [];
    diffRange(a, 0, a.length, b, 0, b.length, ops, { cost: maxCost ?? 20_000_000 });
    return ops;
}

/** Gutter ranges from edit ops: delete+insert blocks are 'modified', lone inserts 'added', lone deletes 'deleted'. */
export function lineChangesFromOps(base: readonly string[], ops: readonly LineDiffOp[]): GitLineChange[] {
    const changes: GitLineChange[] = [];
    let oldIndex = 0;
    let newIndex = 0;
    let i = 0;
    while (i < ops.length) {
        const op = ops[i];
        if (op[0] === 0) {
            oldIndex += op[1];
            newIndex += op[1];
            i++;
            continue;
        }
        let deleted = 0;
        let inserted = 0;
        while (i < ops.length && ops[i][0] !== 0) {
            if (ops[i][0] === 1) {
                deleted += ops[i][1];
            } else {
                inserted += ops[i][1];
            }
            i++;
        }
        const baseText = base.slice(oldIndex, oldIndex + deleted);
        if (deleted > 0 && inserted > 0) {
            changes.push({ kind: 'modified', startLine: newIndex + 1, lineCount: inserted, baseText, baseStart: oldIndex + 1 });
        } else if (inserted > 0) {
            changes.push({ kind: 'added', startLine: newIndex + 1, lineCount: inserted, baseText: [], baseStart: oldIndex + 1 });
        } else {
            changes.push({ kind: 'deleted', startLine: newIndex, lineCount: 0, baseText, baseStart: oldIndex + 1 });
        }
        oldIndex += deleted;
        newIndex += inserted;
    }
    return changes;
}

/** Change gutter of `current` against `base` (whole texts). */
export function computeLineChanges(base: string, current: string): GitLineChange[] {
    const baseLines = splitLines(base);
    return lineChangesFromOps(baseLines, diffLines(baseLines, splitLines(current)));
}

/**
 * The functions computeLineChanges needs, for serializing into a worker. computeLineChanges is first; the
 * worker source declares the helpers and calls the first one as an expression (bundlers may rename
 * functions, so it must not be called by name).
 */
export const LINE_DIFF_FUNCTIONS: readonly ((...args: never[]) => unknown)[] = [computeLineChanges, splitLines, pushOp, diffRange, diffBisect, diffLines, lineChangesFromOps];
