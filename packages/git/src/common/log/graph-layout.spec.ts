import * as assert from 'assert';
import type { GitGraphRow } from '../git-advanced-protocol.js';
import { EMPTY_GRAPH_STATE, GraphCommit, flatGraph, layoutGraph } from './graph-layout.js';

/** "a:b,c" → { oid: 'a', parents: ['b', 'c'] } */
function commits(...specs: string[]): GraphCommit[] {
    return specs.map(spec => {
        const [oid, parents = ''] = spec.split(':');
        return { oid, parents: parents ? parents.split(',') : [] };
    });
}

/** Compact text of a row's segments: "t0>1 b1>1" (top / bottom, from > to), sorted. */
function segmentsText(row: GitGraphRow): string {
    return row.segments.map(s => `${s.half[0]}${s.from}>${s.to}`).sort().join(' ');
}

function colorOf(row: GitGraphRow, half: 'top' | 'bottom', from: number, to: number): number | undefined {
    return row.segments.find(s => s.half === half && s.from === from && s.to === to)?.color;
}

/**
 * Invariants of any layout: the lanes leaving a row at the bottom are exactly the lanes entering the next
 * row at the top (same columns, same colours); in a row, every lane entering the middle either is the node
 * or continues to the bottom; columns are dense.
 */
function assertContinuous(rows: readonly GitGraphRow[]): void {
    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const tops = row.segments.filter(s => s.half === 'top');
        const bottoms = row.segments.filter(s => s.half === 'bottom');
        const middleIn = new Set(tops.map(s => s.to));
        middleIn.add(row.column);
        const middleOut = new Set(bottoms.map(s => s.from));
        for (const column of middleOut) {
            assert.ok(middleIn.has(column), `row ${r}: bottom segment from column ${column} has no lane in the middle`);
        }
        for (const column of middleIn) {
            assert.ok(column === row.column || middleOut.has(column), `row ${r}: lane in column ${column} stops in the middle`);
        }
        assert.deepStrictEqual([...middleIn].sort((a, b) => a - b), [...middleIn].map((_, i) => i), `row ${r}: middle columns are not dense`);
        if (r + 1 < rows.length) {
            const out = new Set(bottoms.map(s => `${s.to}:${s.color}`));
            const next = new Set(rows[r + 1].segments.filter(s => s.half === 'top').map(s => `${s.from}:${s.color}`));
            assert.deepStrictEqual([...out].sort(), [...next].sort(), `rows ${r} → ${r + 1}: lanes do not continue`);
        } else {
            // Nothing leaves the last row when the history is complete.
        }
    }
}

describe('graph layout', () => {

    it('lays a linear history in one lane with one colour', () => {
        const { rows, state, maxColumns } = layoutGraph(commits('c:b', 'b:a', 'a'));
        assert.deepStrictEqual(rows.map(r => r.column), [0, 0, 0]);
        assert.deepStrictEqual(rows.map(r => r.color), [0, 0, 0]);
        assert.deepStrictEqual(rows.map(segmentsText), ['b0>0', 'b0>0 t0>0', 't0>0']);
        assert.strictEqual(maxColumns, 1);
        assert.deepStrictEqual(state.lanes, []);
        assertContinuous(rows);
    });

    it('draws a merge: second parent opens a lane, the branch-off converges into the fork point', () => {
        const { rows, maxColumns } = layoutGraph(commits('m:a,b', 'a:c', 'b:c', 'c'));
        assert.deepStrictEqual(rows.map(r => r.column), [0, 0, 1, 0]);
        assert.deepStrictEqual(rows.map(segmentsText), [
            'b0>0 b0>1',
            'b0>0 b1>1 t0>0 t1>1',
            'b0>0 b1>1 t0>0 t1>1',
            't0>0 t1>0'
        ]);
        const merged = colorOf(rows[0], 'bottom', 0, 1);
        assert.notStrictEqual(merged, rows[0].color, 'the merged branch gets its own colour');
        assert.strictEqual(rows[2].color, merged, 'the merged branch keeps its colour');
        assert.strictEqual(rows[1].color, rows[0].color, 'the first parent keeps the merge commit colour');
        assert.strictEqual(colorOf(rows[3], 'top', 1, 0), merged, 'the branch-off line keeps the branch colour');
        assert.strictEqual(maxColumns, 2);
        assertContinuous(rows);
    });

    it('draws an octopus merge with a lane per parent', () => {
        const { rows, maxColumns } = layoutGraph(commits('m:a,b,c', 'a:r', 'b:r', 'c:r', 'r'));
        assert.strictEqual(segmentsText(rows[0]), 'b0>0 b0>1 b0>2');
        assert.deepStrictEqual(rows.map(r => r.column), [0, 0, 1, 2, 0]);
        assert.strictEqual(segmentsText(rows[4]), 't0>0 t1>0 t2>0');
        assert.strictEqual(new Set(rows[0].segments.map(s => s.color)).size, 3, 'three colours');
        assert.strictEqual(maxColumns, 3);
        assertContinuous(rows);
    });

    it('keeps parallel branches in their own lanes and colours until they meet', () => {
        const { rows } = layoutGraph(commits('x2:x1', 'y2:y1', 'x1:p', 'y1:p', 'p'));
        assert.deepStrictEqual(rows.map(r => r.column), [0, 1, 0, 1, 0]);
        assert.strictEqual(rows[0].color, rows[2].color);
        assert.strictEqual(rows[1].color, rows[3].color);
        assert.notStrictEqual(rows[0].color, rows[1].color);
        assert.strictEqual(segmentsText(rows[1]), 'b0>0 b1>1 t0>0', 'a new tip starts on the right without a top line');
        assert.strictEqual(segmentsText(rows[4]), 't0>0 t1>0');
        assertContinuous(rows);
    });

    it('compacts lanes: a closed lane makes the lanes on its right move left', () => {
        const { rows } = layoutGraph(commits('a:r', 'b:r', 'c:q', 'r:q', 'q'));
        assert.deepStrictEqual(rows.map(r => r.column), [0, 1, 2, 0, 0]);
        assert.strictEqual(segmentsText(rows[3]), 'b0>0 b1>1 t0>0 t1>0 t2>1');
        assert.strictEqual(colorOf(rows[3], 'top', 2, 1), rows[2].color, 'the shifted lane keeps its colour');
        assertContinuous(rows);
    });

    it('joins the lane that already waits for a merge parent instead of opening one', () => {
        const { rows, maxColumns } = layoutGraph(commits('f:b', 'm:a,b', 'a:r', 'b:r', 'r'));
        assert.strictEqual(rows[1].column, 1);
        assert.strictEqual(segmentsText(rows[1]), 'b0>0 b1>0 b1>1 t0>0');
        assert.strictEqual(colorOf(rows[1], 'bottom', 1, 0), rows[0].color, 'the merge line takes the joined lane colour');
        assert.strictEqual(maxColumns, 2);
        assertContinuous(rows);
    });

    it('closes the lane of a root commit and ignores duplicate parents', () => {
        const { rows, state } = layoutGraph(commits('m:a,a', 'a', 'z'));
        assert.strictEqual(segmentsText(rows[0]), 'b0>0');
        assert.strictEqual(segmentsText(rows[1]), 't0>0');
        assert.strictEqual(segmentsText(rows[2]), '', 'an unrelated root is a lone node');
        assert.strictEqual(rows[2].column, 0);
        assert.deepStrictEqual(state.lanes, []);
    });

    it('continues across pages exactly like one layout', () => {
        const history = commits(
            'h:g,e', 't:s', 'g:f', 'e:d', 's:c', 'f:c', 'd:c,b', 'c:b', 'b:a', 'x:a', 'a');
        const whole = layoutGraph(history);
        for (const size of [1, 2, 3, 4, 5]) {
            let state = EMPTY_GRAPH_STATE;
            const rows: GitGraphRow[] = [];
            let maxColumns = 0;
            for (let start = 0; start < history.length; start += size) {
                const page = layoutGraph(history.slice(start, start + size), state);
                rows.push(...page.rows);
                state = page.state;
                maxColumns = Math.max(maxColumns, page.maxColumns);
            }
            assert.deepStrictEqual(rows, whole.rows, `pages of ${size}`);
            assert.strictEqual(maxColumns, whole.maxColumns);
            assert.deepStrictEqual(state, whole.state);
        }
        assertContinuous(whole.rows);
    });

    it('keeps the state JSON-serializable (it travels in the cursor cache)', () => {
        const page = layoutGraph(commits('m:a,b', 'a:c'));
        const copy = JSON.parse(JSON.stringify(page.state));
        assert.deepStrictEqual(layoutGraph(commits('b:c', 'c'), copy).rows, layoutGraph(commits('b:c', 'c'), page.state).rows);
        assert.deepStrictEqual(page.state.lanes.map(l => l.oid), ['c', 'b']);
    });

    it('lays out a big random history continuously', () => {
        // Deterministic pseudo-random DAG in topological order: each commit has 1–3 parents among later ones.
        let seed = 7;
        const random = (): number => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };
        const count = 2000;
        const history: GraphCommit[] = [];
        for (let i = 0; i < count; i++) {
            const parents: string[] = [];
            if (i < count - 1) {
                parents.push(`c${i + 1 + Math.floor(random() * Math.min(5, count - i - 1))}`);
                if (random() < 0.15 && i < count - 2) {
                    parents.push(`c${i + 1 + Math.floor(random() * Math.min(40, count - i - 1))}`);
                }
            }
            history.push({ oid: `c${i}`, parents });
        }
        const started = Date.now();
        const layout = layoutGraph(history);
        assert.ok(Date.now() - started < 500, 'fast');
        assertContinuous(layout.rows);
        assert.deepStrictEqual(layout.state.lanes, []);
    });

    it('flat rows for filtered views', () => {
        const flat = flatGraph(3);
        assert.deepStrictEqual(flat.rows, [{ column: 0, color: 0, segments: [] }, { column: 0, color: 0, segments: [] }, { column: 0, color: 0, segments: [] }]);
        assert.strictEqual(flat.maxColumns, 1);
        assert.strictEqual(flatGraph(0).maxColumns, 0);
    });
});
