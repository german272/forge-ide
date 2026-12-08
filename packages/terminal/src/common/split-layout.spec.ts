import * as assert from 'assert';
import type { SplitNode } from './terminal-types.js';
import {
    findLeafPath, insertSplit, leaf, leafIds, neighborLeaf, nodeAt, normalizeLayout, normalizeSizes, removeLeaf, setSizesAt, structureKey
} from './split-layout.js';

const h = (children: SplitNode[], sizes?: number[]): SplitNode => ({ kind: 'split', orientation: 'horizontal', children, sizes });
const v = (children: SplitNode[], sizes?: number[]): SplitNode => ({ kind: 'split', orientation: 'vertical', children, sizes });

function approx(actual: readonly number[] | undefined, expected: readonly number[]): void {
    assert.ok(actual, 'sizes expected');
    assert.strictEqual(actual.length, expected.length);
    actual.forEach((size, index) => assert.ok(Math.abs(size - expected[index]) < 1e-9, `${actual} != ${expected}`));
}

describe('terminal split layout', () => {

    it('lists leaves and finds paths', () => {
        const tree = h([leaf('a'), v([leaf('b'), leaf('c')])]);
        assert.deepStrictEqual(leafIds(tree), ['a', 'b', 'c']);
        assert.deepStrictEqual(findLeafPath(tree, 'c'), [1, 1]);
        assert.deepStrictEqual(findLeafPath(tree, 'a'), [0]);
        assert.deepStrictEqual(findLeafPath(leaf('x'), 'x'), []);
        assert.strictEqual(findLeafPath(tree, 'zz'), undefined);
        assert.deepStrictEqual(nodeAt(tree, [1, 0]), leaf('b'));
        assert.strictEqual(nodeAt(tree, [0, 0]), undefined);
        assert.strictEqual(nodeAt(tree, []), tree);
    });

    it('normalizes sizes', () => {
        approx(normalizeSizes([2, 2], 2), [0.5, 0.5]);
        approx(normalizeSizes([1, 3], 2), [0.25, 0.75]);
        approx(normalizeSizes(undefined, 3), [1 / 3, 1 / 3, 1 / 3]);
        approx(normalizeSizes([1], 2), [0.5, 0.5]);
        approx(normalizeSizes([1, 0], 2), [0.5, 0.5]);
        approx(normalizeSizes([1, Number.NaN], 2), [0.5, 0.5]);
        assert.deepStrictEqual(normalizeSizes([1], 0), []);
    });

    it('splits a single leaf right and down', () => {
        const right = insertSplit(leaf('a'), 'a', 'b', 'horizontal');
        assert.deepStrictEqual(right, { kind: 'split', orientation: 'horizontal', children: [leaf('a'), leaf('b')], sizes: [0.5, 0.5] });
        const down = insertSplit(leaf('a'), 'a', 'b', 'vertical', true);
        assert.strictEqual(structureKey(down), 'V(b,a)');
    });

    it('joins a split of the same orientation and halves the target', () => {
        const tree = h([leaf('a'), leaf('b')], [0.6, 0.4]);
        const next = insertSplit(tree, 'a', 'c', 'horizontal');
        assert.strictEqual(structureKey(next), 'H(a,c,b)');
        approx((next as { sizes?: number[] }).sizes, [0.3, 0.3, 0.4]);
    });

    it('nests a split of the other orientation', () => {
        const tree = h([leaf('a'), leaf('b')], [0.6, 0.4]);
        const next = insertSplit(tree, 'b', 'c', 'vertical');
        assert.strictEqual(structureKey(next), 'H(a,V(b,c))');
        approx((next as { sizes?: number[] }).sizes, [0.6, 0.4]);
        assert.strictEqual(insertSplit(tree, 'missing', 'c', 'vertical'), tree);
    });

    it('does not mutate its input', () => {
        const tree = h([leaf('a'), leaf('b')], [0.5, 0.5]);
        const copy = JSON.parse(JSON.stringify(tree));
        insertSplit(tree, 'a', 'c', 'horizontal');
        removeLeaf(tree, 'a');
        setSizesAt(tree, [], [1, 3]);
        assert.deepStrictEqual(tree, copy);
    });

    it('removes leaves and collapses single-child splits', () => {
        assert.strictEqual(removeLeaf(leaf('a'), 'a'), undefined);
        assert.deepStrictEqual(removeLeaf(h([leaf('a'), leaf('b')]), 'a'), leaf('b'));
        const tree = h([leaf('a'), v([leaf('b'), leaf('c')])], [0.5, 0.5]);
        const next = removeLeaf(tree, 'c');
        assert.strictEqual(next && structureKey(next), 'H(a,b)');
        const unchanged = removeLeaf(tree, 'zz');
        assert.strictEqual(unchanged, tree);
    });

    it('redistributes the removed size proportionally', () => {
        const tree = h([leaf('a'), leaf('b'), leaf('c')], [0.2, 0.3, 0.5]);
        const next = removeLeaf(tree, 'c');
        approx((next as { sizes?: number[] }).sizes, [0.4, 0.6]);
    });

    it('merges a nested split of the same orientation after a removal', () => {
        // H(a, V(H(b, c), d)) minus d → H(a, H(b, c)) → H(a, b, c)
        const tree = h([leaf('a'), v([h([leaf('b'), leaf('c')], [0.5, 0.5]), leaf('d')])], [0.5, 0.5]);
        const next = removeLeaf(tree, 'd');
        assert.strictEqual(next && structureKey(next), 'H(a,b,c)');
        approx((next as { sizes?: number[] }).sizes, [0.5, 0.25, 0.25]);
    });

    it('normalizes degenerate trees', () => {
        assert.deepStrictEqual(normalizeLayout(h([leaf('a')])), leaf('a'));
        assert.strictEqual(normalizeLayout(h([])), undefined);
        assert.strictEqual(normalizeLayout(undefined), undefined);
        const nested = normalizeLayout(v([v([leaf('a'), leaf('b')]), leaf('c')], [2, 2]));
        assert.strictEqual(nested && structureKey(nested), 'V(a,b,c)');
        approx((nested as { sizes?: number[] }).sizes, [0.25, 0.25, 0.5]);
    });

    it('sets sizes at a path', () => {
        const tree = h([leaf('a'), v([leaf('b'), leaf('c')])]);
        const next = setSizesAt(tree, [1], [1, 3]);
        approx((nodeAt(next, [1]) as { sizes?: number[] }).sizes, [0.25, 0.75]);
        assert.strictEqual(setSizesAt(tree, [0], [1]), tree);
    });

    it('keys the structure without sizes', () => {
        assert.strictEqual(structureKey(h([leaf('a'), leaf('b')], [0.1, 0.9])), structureKey(h([leaf('a'), leaf('b')])));
        assert.notStrictEqual(structureKey(h([leaf('a'), leaf('b')])), structureKey(v([leaf('a'), leaf('b')])));
    });

    it('picks the neighbour pane to focus', () => {
        const tree = h([leaf('a'), v([leaf('b'), leaf('c')])]);
        assert.strictEqual(neighborLeaf(tree, 'a'), 'b');
        assert.strictEqual(neighborLeaf(tree, 'c'), 'b');
        assert.strictEqual(neighborLeaf(leaf('a'), 'a'), undefined);
        assert.strictEqual(neighborLeaf(tree, 'zz'), undefined);
    });
});
