import * as assert from 'assert';
import { buildSearchRegExp, findLineMatches, linePreview, MAX_PREVIEW_LENGTH } from './text-search.js';

const plain = { matchCase: false, wholeWord: false, regex: false };

function regex(text: string, flags = plain): RegExp {
    const result = buildSearchRegExp(text, flags);
    assert.ok(result instanceof RegExp, String(result));
    return result;
}

describe('text search', () => {
    it('escapes plain text and ignores case by default', () => {
        const matches = findLineMatches('a.b axb\nA.B', regex('a.b'));
        assert.deepStrictEqual(matches.map(m => [m.line, m.column, m.length]), [[1, 0, 3], [2, 0, 3]]);
    });

    it('matches case when asked', () => {
        assert.strictEqual(findLineMatches('Foo foo', regex('foo', { ...plain, matchCase: true })).length, 1);
    });

    it('whole words', () => {
        const matches = findLineMatches('foo food foo_bar (foo)', regex('foo', { ...plain, wholeWord: true }));
        assert.deepStrictEqual(matches.map(m => m.column), [0, 18]);
    });

    it('whole words with non-word edges', () => {
        assert.strictEqual(findLineMatches('a.b(x) c.b(x)', regex('.b(', { ...plain, wholeWord: true })).length, 2);
    });

    it('regular expressions with an invalid pattern report an error', () => {
        assert.strictEqual(typeof buildSearchRegExp('a(', { ...plain, regex: true }), 'string');
        assert.strictEqual(findLineMatches('x1 x22', regex('x\\d+', { ...plain, regex: true })).length, 2);
    });

    it('does not span lines and skips empty matches', () => {
        const matches = findLineMatches('ab\ncd', regex('b\\s*c?|^', { ...plain, regex: true }));
        assert.deepStrictEqual(matches.map(m => [m.line, m.column, m.length]), [[1, 1, 1]]);
    });

    it('handles CRLF line ends', () => {
        const [match] = findLineMatches('one\r\ntwo three', regex('three'));
        assert.deepStrictEqual([match.line, match.column, match.preview], [2, 4, 'two three']);
    });

    it('cuts a window out of very long lines', () => {
        const line = 'x'.repeat(1000) + 'needle' + 'y'.repeat(1000);
        const preview = linePreview(line, 1000, 6);
        assert.ok(preview.preview.length < MAX_PREVIEW_LENGTH);
        assert.strictEqual(preview.preview.substring(preview.previewColumn, preview.previewColumn + 6), 'needle');
    });
});
