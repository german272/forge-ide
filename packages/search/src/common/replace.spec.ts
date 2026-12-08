import * as assert from 'assert';
import { applyOffsetEdits, expandReplacement, replacementEdits } from './replace.js';
import { buildSearchRegExp, findOccurrences } from './text-search.js';

function occurrencesOf(text: string, pattern: string, isRegex = true) {
    const re = buildSearchRegExp(pattern, { matchCase: true, wholeWord: false, regex: isRegex });
    assert.ok(re instanceof RegExp);
    return findOccurrences(text, re);
}

describe('replacement', () => {
    it('is literal without regex mode', () => {
        assert.strictEqual(expandReplacement('$1 \\n', { groups: ['ab', 'a'] }, false), '$1 \\n');
    });

    it('expands groups, whole match, dollars and escapes', () => {
        const occurrence = { groups: ['foo-bar', 'foo', 'bar'] };
        assert.strictEqual(expandReplacement('$2-$1', occurrence, true), 'bar-foo');
        assert.strictEqual(expandReplacement('[$&|$0]', occurrence, true), '[foo-bar|foo-bar]');
        assert.strictEqual(expandReplacement('$$1 \\t\\n\\\\', occurrence, true), '$1 \t\n\\');
        assert.strictEqual(expandReplacement('$9 $', occurrence, true), '$9 $');
        assert.strictEqual(expandReplacement('$12', occurrence, true), 'foo2');
    });

    it('expands named groups', () => {
        const [occurrence] = occurrencesOf('key=value', '(?<k>\\w+)=(?<v>\\w+)');
        assert.strictEqual(expandReplacement('${v}:$<k>', occurrence, true), 'value:key');
    });

    it('replaces every occurrence in a text', () => {
        const text = 'let a = 1;\nlet bb = 22;';
        const edits = replacementEdits(occurrencesOf(text, 'let (\\w+) = (\\d+)'), 'const $1: number = $2', true);
        assert.strictEqual(applyOffsetEdits(text, edits), 'const a: number = 1;\nconst bb: number = 22;');
    });
});
