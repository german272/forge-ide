import * as assert from 'assert';
import { LineDiffOp, computeLineChanges, diffLines, lineChangesFromOps, splitLines } from './line-diff.js';

/** Applies ops to base, taking inserted lines from current: must give current back. */
function replay(base: string[], current: string[], ops: LineDiffOp[]): string[] {
    const result: string[] = [];
    let i = 0;
    let j = 0;
    for (const [kind, count] of ops) {
        if (kind === 0) {
            for (let k = 0; k < count; k++) {
                assert.strictEqual(base[i + k], current[j + k], 'equal run must match');
                result.push(base[i + k]);
            }
            i += count;
            j += count;
        } else if (kind === 1) {
            i += count;
        } else {
            result.push(...current.slice(j, j + count));
            j += count;
        }
    }
    assert.strictEqual(i, base.length);
    assert.strictEqual(j, current.length);
    return result;
}

function editCost(ops: LineDiffOp[]): number {
    return ops.filter(op => op[0] !== 0).reduce((sum, op) => sum + op[1], 0);
}

/** Classic LCS length (small inputs) to check Myers finds a minimal script. */
function lcs(a: string[], b: string[]): number {
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
        }
    }
    return dp[a.length][b.length];
}

describe('line diff (Myers) and gutter ranges', () => {

    it('splits lines with any terminator, no phantom last line', () => {
        assert.deepStrictEqual(splitLines(''), []);
        assert.deepStrictEqual(splitLines('a\nb\n'), ['a', 'b']);
        assert.deepStrictEqual(splitLines('a\r\nb'), ['a', 'b']);
        assert.deepStrictEqual(splitLines('a\n\n'), ['a', '']);
    });

    it('finds a minimal edit script on random inputs', () => {
        let seed = 42;
        const random = (): number => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff;
            return seed / 0x7fffffff;
        };
        for (let round = 0; round < 300; round++) {
            const alphabet = 1 + Math.floor(random() * 5);
            const a = Array.from({ length: Math.floor(random() * 20) }, () => String(Math.floor(random() * alphabet)));
            const b = Array.from({ length: Math.floor(random() * 20) }, () => String(Math.floor(random() * alphabet)));
            const ops = diffLines(a, b);
            assert.deepStrictEqual(replay(a, b, ops), b);
            assert.strictEqual(editCost(ops), a.length + b.length - 2 * lcs(a, b), `minimal for ${a} → ${b}`);
        }
    });

    it('stays correct (coarser) past the cost budget', () => {
        const a = Array.from({ length: 300 }, (_, i) => `a${i}`);
        const b = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? `a${i}` : `b${i}`));
        const ops = diffLines(a, b, 10);
        assert.deepStrictEqual(replay(a, b, ops), b);
    });

    it('turns ops into added / modified / deleted ranges', () => {
        const base = 'one\ntwo\nthree\nfour\nfive\n';
        const current = 'zero\none\nTWO\nthree\nfive\nsix\n';
        assert.deepStrictEqual(computeLineChanges(base, current), [
            { kind: 'added', startLine: 1, lineCount: 1, baseText: [], baseStart: 1 },
            { kind: 'modified', startLine: 3, lineCount: 1, baseText: ['two'], baseStart: 2 },
            { kind: 'deleted', startLine: 4, lineCount: 0, baseText: ['four'], baseStart: 4 },
            { kind: 'added', startLine: 6, lineCount: 1, baseText: [], baseStart: 6 }
        ]);
    });

    it('deletion at the top is reported after line 0', () => {
        assert.deepStrictEqual(computeLineChanges('a\nb\nc\n', 'c\n'), [{ kind: 'deleted', startLine: 0, lineCount: 0, baseText: ['a', 'b'], baseStart: 1 }]);
        assert.deepStrictEqual(computeLineChanges('a\n', 'a\n'), []);
        assert.deepStrictEqual(lineChangesFromOps([], [[2, 2]]), [{ kind: 'added', startLine: 1, lineCount: 2, baseText: [], baseStart: 1 }]);
    });

    it('is fast on a large file with few edits', () => {
        const base = Array.from({ length: 100_000 }, (_, i) => `line ${i}`);
        const current = [...base];
        current[10] = 'changed';
        current.splice(50_000, 0, 'inserted');
        current.splice(90_000, 3);
        const started = Date.now();
        const changes = lineChangesFromOps(base, diffLines(base, current));
        assert.ok(Date.now() - started < 1000);
        assert.deepStrictEqual(changes.map(c => c.kind), ['modified', 'added', 'deleted']);
    });
});
