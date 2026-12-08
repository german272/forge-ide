import * as assert from 'assert';
import { scrollTopToReveal, visibleRange } from './virtual-range.js';
import { excludedNamesFromGlobs } from './files-exclude.js';

describe('tree virtualization range', () => {

    it('renders only the viewport plus overscan', () => {
        assert.deepStrictEqual(visibleRange(0, 240, 24, 10_000, 5), { start: 0, end: 16 });
        assert.deepStrictEqual(visibleRange(24 * 1000, 240, 24, 10_000, 5), { start: 995, end: 1016 });
        const range = visibleRange(24 * 5000, 1200, 24, 10_000, 8);
        assert.ok(range.end - range.start < 100);
    });

    it('clamps at the ends', () => {
        assert.deepStrictEqual(visibleRange(0, 240, 24, 3, 5), { start: 0, end: 3 });
        assert.deepStrictEqual(visibleRange(24 * 20_000, 240, 24, 100, 5), { start: 94, end: 100 });
        assert.deepStrictEqual(visibleRange(0, 240, 24, 0, 5), { start: 0, end: 0 });
    });

    it('computes the scroll position that reveals a row', () => {
        assert.strictEqual(scrollTopToReveal(2, 0, 240, 24, false), undefined);
        assert.strictEqual(scrollTopToReveal(20, 0, 240, 24, false), 21 * 24 - 240);
        assert.strictEqual(scrollTopToReveal(1, 240, 240, 24, false), 24);
        assert.strictEqual(scrollTopToReveal(100, 0, 240, 24, true), 2400 - 108);
    });
});

describe('tree files.exclude', () => {
    it('takes exact-name patterns only', () => {
        const names = excludedNamesFromGlobs({ '**/.git': true, '**/.DS_Store': true, 'CVS': true, '**/*.pyc': true, '**/off': false, 'a/b': true });
        assert.deepStrictEqual([...names].sort(), ['.DS_Store', '.git', 'CVS']);
        assert.strictEqual(excludedNamesFromGlobs(undefined).size, 0);
    });
});
