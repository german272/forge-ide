import * as assert from 'assert';
import type { FileMatches, LineMatch } from './search-protocol.js';
import { buildTreeRows, removeRow, stepOccurrence } from './result-tree.js';
import { counterText, moveSelection, ResultSet, rowText } from './search-results.js';
import { relativePath, rootOf } from './uri-paths.js';

const ROOT = 'file:///work/app';

function match(line: number, column = 0, preview = 'foo'): LineMatch {
    return { line, column, length: 3, preview, previewColumn: column };
}

function file(path: string, ...matches: LineMatch[]): FileMatches {
    return { fileUri: `${ROOT}/${path}`, rootUri: ROOT, matches };
}

describe('result set', () => {
    it('flattens files into rows up to the limit and counts everything', () => {
        const set = new ResultSet(3);
        set.add([file('a.ts', match(1), match(2)), file('b.ts', match(5))]);
        set.add([file('c.ts', match(1)), file('a.ts', match(9))]);
        assert.strictEqual(set.rows.length, 3);
        assert.strictEqual(set.matchCount, 4);
        assert.strictEqual(set.fileCount, 3);
        assert.ok(set.overLimit);
        assert.deepStrictEqual(set.rows.map(row => [row.file.fileUri.split('/').pop(), row.match.line]), [['a.ts', 1], ['a.ts', 2], ['b.ts', 5]]);
    });

    it('counter text', () => {
        assert.strictEqual(counterText(120, 34, false), '120 matches in 34 files');
        assert.strictEqual(counterText(1, 1, false), '1 match in 1 file');
        assert.strictEqual(counterText(0, 0, false), 'No matches');
        assert.strictEqual(counterText(1000, 12, true), '1000+ matches in 12+ files');
        assert.strictEqual(counterText(1500, 12, false), '1000+ matches in 12+ files');
    });

    it('row text trims indentation and keeps the highlight on the match', () => {
        const text = rowText({ line: 1, column: 8, length: 3, preview: '        foo();', previewColumn: 8 });
        assert.deepStrictEqual(text, { text: 'foo();', highlightStart: 0, highlightEnd: 3 });
    });

    it('moves the selection within bounds', () => {
        assert.strictEqual(moveSelection(-1, 1, 5), 0);
        assert.strictEqual(moveSelection(4, 1, 5), 4);
        assert.strictEqual(moveSelection(0, -1, 5), 0);
        assert.strictEqual(moveSelection(2, 1, 0), -1);
    });
});

describe('result tree', () => {
    const files = [file('src/b.ts', match(3)), file('src/a.ts', match(1), match(2)), file('readme.md', match(7))];

    it('groups folder → file → lines, sorted', () => {
        const rows = buildTreeRows(files, { groupByFolder: true, collapsed: new Set() });
        assert.deepStrictEqual(rows.map(row => `${row.depth}:${row.kind}:${row.kind === 'line' ? row.match?.line : row.label}`), [
            '0:folder:app', '1:file:readme.md', '2:line:7',
            '0:folder:src', '1:file:a.ts', '2:line:1', '2:line:2', '1:file:b.ts', '2:line:3'
        ]);
        assert.strictEqual(rows[3].count, 3);
    });

    it('flat list of files with their folder, collapsing hides lines', () => {
        const rows = buildTreeRows(files, { groupByFolder: false, collapsed: new Set([`f:${ROOT}/src/a.ts`]) });
        assert.deepStrictEqual(rows.map(row => `${row.kind}:${row.label}:${row.detail ?? ''}`), [
            'file:readme.md:', 'line:foo:', 'file:a.ts:src', 'file:b.ts:src', 'line:foo:'
        ]);
    });

    it('removes folders, files and lines', () => {
        assert.strictEqual(removeRow(files, `d:${ROOT}|src`).length, 1);
        assert.strictEqual(removeRow(files, `f:${ROOT}/readme.md`).length, 2);
        const withoutLine = removeRow(files, `m:${ROOT}/src/a.ts#0`);
        assert.deepStrictEqual(withoutLine.find(entry => entry.fileUri.endsWith('a.ts'))?.matches.map(entry => entry.line), [2]);
        assert.strictEqual(removeRow(files, `m:${ROOT}/readme.md#0`).length, 2);
    });

    it('steps through occurrences in tree order', () => {
        const first = stepOccurrence(files, true, undefined, 1);
        assert.strictEqual(first?.match.line, 7);
        const second = stepOccurrence(files, true, first, 1);
        assert.deepStrictEqual([second?.fileUri.endsWith('a.ts'), second?.matchIndex], [true, 0]);
        assert.strictEqual(stepOccurrence(files, true, undefined, -1)?.match.line, 3);
        assert.strictEqual(stepOccurrence(files, true, { fileUri: `${ROOT}/src/b.ts`, matchIndex: 0 }, 1), undefined);
    });
});

describe('uri paths', () => {
    it('relative paths and roots', () => {
        assert.strictEqual(relativePath(ROOT, `${ROOT}/src/my%20file.ts`), 'src/my file.ts');
        assert.strictEqual(relativePath(ROOT, 'file:///other/x.ts'), '/other/x.ts');
        assert.strictEqual(rootOf(`${ROOT}/pkg/a.ts`, ['file:///work', ROOT]), ROOT);
        assert.strictEqual(rootOf('file:///elsewhere/a.ts', [ROOT]), '');
    });
});
