import * as assert from 'assert';
import { compareEntries, compareNames, naturalCompareKeys, sortEntries } from './natural-sort.js';

describe('tree natural sort', () => {

    it('compares digit runs by value', () => {
        assert.ok(naturalCompareKeys('file2', 'file10') < 0);
        assert.ok(naturalCompareKeys('file10', 'file2') > 0);
        assert.ok(naturalCompareKeys('a1b2', 'a1b10') < 0);
        assert.strictEqual(naturalCompareKeys('same', 'same'), 0);
    });

    it('orders leading zeros after the plain number, prefixes first', () => {
        assert.ok(naturalCompareKeys('file1', 'file01') < 0);
        assert.ok(naturalCompareKeys('file', 'file1') < 0);
        assert.ok(naturalCompareKeys('file-00001', 'file-00010') < 0);
    });

    it('is case-insensitive with a stable tie-break', () => {
        assert.ok(compareNames('apple', 'Banana') < 0);
        assert.ok(compareNames('Banana', 'apple') > 0);
        assert.ok(compareNames('README.md', 'readme.md') < 0);
        assert.strictEqual(compareNames('x', 'x'), 0);
    });

    it('puts folders before files', () => {
        assert.ok(compareEntries({ name: 'z', isDir: true }, { name: 'a', isDir: false }) < 0);
        assert.ok(compareEntries({ name: 'a', isDir: false }, { name: 'z', isDir: true }) > 0);
    });

    it('sorts like WebStorm', () => {
        const entries = [
            { name: 'file10.ts', isDir: false },
            { name: 'src', isDir: true },
            { name: 'File2.ts', isDir: false },
            { name: '.gitignore', isDir: false },
            { name: 'node_modules', isDir: true },
            { name: 'file1.ts', isDir: false },
            { name: 'Assets', isDir: true }
        ];
        assert.deepStrictEqual(sortEntries(entries).map(entry => entry.name),
            ['Assets', 'node_modules', 'src', '.gitignore', 'file1.ts', 'File2.ts', 'file10.ts']);
    });

    it('sorts 10 000 names quickly', () => {
        const entries = Array.from({ length: 10_000 }, (_, i) => ({ name: `file-${(i * 7919) % 10_000}.ts`, isDir: i % 50 === 0 }));
        const started = Date.now();
        sortEntries(entries);
        const elapsed = Date.now() - started;
        assert.ok(entries[0].isDir);
        assert.ok(elapsed < 200, `sorting took ${elapsed} ms`);
    });
});
