import * as assert from 'assert';
import { applyFilePatch, joinPatch, parseDiffHeaderPaths, parseHunks, splitLinesKeepEnds, splitPatch, unquotePath } from './patch-split.js';

const ZERO = '0'.repeat(40);
const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);

const MODIFIED = [
    'diff --git a/src/one.ts b/src/one.ts',
    `index ${OID_A}..${OID_B} 100644`,
    '--- a/src/one.ts',
    '+++ b/src/one.ts',
    '@@ -1,3 +1,3 @@',
    ' line 1',
    '-line 2',
    '+line two',
    ' line 3',
    ''
].join('\n');

const ADDED = [
    'diff --git a/new file.txt b/new file.txt',
    'new file mode 100644',
    `index ${ZERO}..${OID_B}`,
    '--- /dev/null',
    '+++ b/new file.txt\t',
    '@@ -0,0 +1,2 @@',
    '+hello',
    '+world',
    '\\ No newline at end of file',
    ''
].join('\n');

const DELETED = [
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    `index ${OID_A}..${ZERO}`,
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    ''
].join('\n');

const BINARY = [
    'diff --git a/img.png b/img.png',
    'new file mode 100644',
    `index ${ZERO}..${OID_B}`,
    'GIT binary patch',
    'literal 4',
    'LcmZQzWMT#Y01f~L',
    '',
    'literal 0',
    'HcmV?d00001',
    '',
    ''
].join('\n');

describe('patch split', () => {

    it('unquotes C-quoted paths (octal bytes, escapes)', () => {
        assert.strictEqual(unquotePath('"a/t\\303\\244st\\tx\\"q\\\\"'), 'a/t\xc3\xa4st\tx"q\\');
        assert.strictEqual(unquotePath('plain'), 'plain');
    });

    it('reads header paths: plain, with spaces, quoted', () => {
        assert.deepStrictEqual(parseDiffHeaderPaths('diff --git a/x.ts b/x.ts'), { a: 'x.ts', b: 'x.ts' });
        assert.deepStrictEqual(parseDiffHeaderPaths('diff --git a/my b/file b/my b/file'), { a: 'my b/file', b: 'my b/file' });
        assert.deepStrictEqual(parseDiffHeaderPaths('diff --git "a/q\\"x" "b/q\\"x"'), { a: 'q"x', b: 'q"x' });
        assert.deepStrictEqual(parseDiffHeaderPaths('diff --git a/old b/new'), { a: 'old', b: 'new' });
    });

    it('splits a patch into files with status, oids and binary flag', () => {
        const patch = MODIFIED + ADDED + DELETED + BINARY;
        const files = splitPatch(patch);
        assert.deepStrictEqual(files.map(f => [f.path, f.status, f.binary, f.oldOid, f.newOid]), [
            ['src/one.ts', 'modified', false, OID_A, OID_B],
            ['new file.txt', 'added', false, undefined, OID_B],
            ['gone.txt', 'deleted', false, OID_A, undefined],
            ['img.png', 'added', true, undefined, OID_B]
        ]);
        assert.strictEqual(files[0].text, MODIFIED);
        assert.strictEqual(files[3].text, BINARY);
        // Lossless: joining every part gives the patch back; a subset is a valid patch of those files.
        assert.strictEqual(joinPatch(files), patch);
        assert.strictEqual(joinPatch([files[1], files[3]]), ADDED + BINARY);
    });

    it('decodes raw (latin1) path bytes with the given decoder', () => {
        const raw = 'diff --git "a/\\303\\244.txt" "b/\\303\\244.txt"\nindex 1..2 100644\n--- "a/\\303\\244.txt"\n+++ "b/\\303\\244.txt"\n@@ -1 +1 @@\n-a\n+b\n';
        const [file] = splitPatch(raw, value => Buffer.from(value, 'latin1').toString('utf8'));
        assert.strictEqual(file.path, 'ä.txt');
    });

    it('handles renames', () => {
        const patch = 'diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n';
        const [file] = splitPatch(patch);
        assert.deepStrictEqual([file.path, file.oldPath, file.status], ['new.ts', 'old.ts', 'renamed']);
    });

    it('parses hunks with «No newline at end of file»', () => {
        const [hunk] = parseHunks(ADDED);
        assert.deepStrictEqual(hunk.lines, [{ kind: '+', text: 'hello\n' }, { kind: '+', text: 'world' }]);
        assert.deepStrictEqual(splitLinesKeepEnds('a\nb'), ['a\n', 'b']);
        assert.deepStrictEqual(splitLinesKeepEnds('a\n'), ['a\n']);
    });

    it('applies text hunks in memory', () => {
        const [modified, added, deleted] = splitPatch(MODIFIED + ADDED + DELETED);
        assert.strictEqual(applyFilePatch('line 1\nline 2\nline 3\nline 4\n', modified), 'line 1\nline two\nline 3\nline 4\n');
        assert.strictEqual(applyFilePatch('', added), 'hello\nworld');
        assert.strictEqual(applyFilePatch('bye\n', deleted), '');
        // Context does not match → undefined.
        assert.strictEqual(applyFilePatch('other\n', modified), undefined);
        assert.strictEqual(applyFilePatch('', { text: BINARY, binary: true }), undefined);
    });

    it('applies several hunks, CRLF lines and a removed final newline', () => {
        const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map(l => `${l}\r\n`).join('');
        const patch = [
            'diff --git a/f b/f',
            '--- a/f',
            '+++ b/f',
            '@@ -1,2 +1,3 @@',
            ' a\r',
            '+a2\r',
            ' b\r',
            '@@ -9,2 +10,2 @@',
            ' i\r',
            '-j\r',
            '+J',
            '\\ No newline at end of file',
            ''
        ].join('\n');
        const [file] = splitPatch(patch);
        const after = applyFilePatch(before, file);
        assert.strictEqual(after, 'a\r\na2\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng\r\nh\r\ni\r\nJ');
    });
});
