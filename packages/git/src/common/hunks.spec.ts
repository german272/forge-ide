import * as assert from 'assert';
import { addedLines, buildPartialPatch, findStaleHunks, hunkId, newFileHunks, parseUnifiedDiff, quoteGitPath, unquoteGitPath } from './hunks.js';

const DIFF = [
    'diff --git a/my file.txt b/my file.txt',
    'index 587be6b..b77b4eb 100644',
    '--- a/my file.txt\t',
    '+++ b/my file.txt\t',
    '@@ -2 +2 @@ fn',
    '-two',
    '+TWO',
    '@@ -4,0 +5,2 @@',
    '+inserted 1',
    '+inserted 2',
    '@@ -7,2 +9,0 @@',
    '-seven',
    '-eight',
    '@@ -10 +11 @@',
    '-last',
    '\\ No newline at end of file',
    '+last!',
    '\\ No newline at end of file',
    'diff --git a/image.png b/image.png',
    'index 1..2 100644',
    'Binary files a/image.png and b/image.png differ',
    'diff --git "a/tab\\there" "b/tab\\there"',
    'new file mode 100644',
    '--- /dev/null',
    '+++ "b/tab\\there"',
    '@@ -0,0 +1 @@',
    '+x',
    ''
].join('\n');

describe('git hunks: -U0 parsing and partial patches', () => {

    it('parses hunks, counts, no-EOL markers, binary and quoted names', () => {
        const files = parseUnifiedDiff(DIFF);
        assert.strictEqual(files.length, 3);
        const [text, image, quoted] = files;
        assert.strictEqual(text.newPath, 'my file.txt');
        assert.deepStrictEqual(text.hunks.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines]), [[2, 1, 2, 1], [4, 0, 5, 2], [7, 2, 9, 0], [10, 1, 11, 1]]);
        assert.deepStrictEqual(text.hunks[1].newText, ['inserted 1', 'inserted 2']);
        assert.ok(text.hunks[3].oldNoEol && text.hunks[3].newNoEol);
        assert.ok(!text.hunks[0].oldNoEol);
        assert.ok(text.hunks[0].id.startsWith('2,1,2,1:'));
        assert.strictEqual(image.binary, true);
        assert.strictEqual(image.newPath, 'image.png');
        assert.strictEqual(quoted.newPath, 'tab\there');
        assert.strictEqual(quoted.oldPath, undefined);
        assert.strictEqual(quoted.newFile, true);
    });

    it('ids depend on position and text', () => {
        const base = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, oldText: ['a'], newText: ['b'] };
        assert.strictEqual(hunkId(base), hunkId({ ...base }));
        assert.notStrictEqual(hunkId(base), hunkId({ ...base, newText: ['c'] }));
        assert.notStrictEqual(hunkId(base), hunkId({ ...base, oldStart: 2, newStart: 2 }));
    });

    it('builds a patch of the selected hunks with recomputed new positions', () => {
        const hunks = parseUnifiedDiff(DIFF)[0].hunks;
        // Skip the first (modification, delta 0) and the insertion (delta +2): the deletion and the last hunk shift.
        const patch = buildPartialPatch('my file.txt', hunks, [hunks[2].id, hunks[3].id]);
        assert.strictEqual(patch, [
            'diff --git a/my file.txt b/my file.txt',
            '--- a/my file.txt',
            '+++ b/my file.txt',
            '@@ -7,2 +6,0 @@',
            '-seven',
            '-eight',
            '@@ -10,1 +8,1 @@',
            '-last',
            '\\ No newline at end of file',
            '+last!',
            '\\ No newline at end of file',
            ''
        ].join('\n'));
        const withInsert = buildPartialPatch('my file.txt', hunks, new Set([hunks[1].id, hunks[3].id]))!;
        assert.ok(withInsert.includes('@@ -4,0 +5,2 @@'));
        assert.ok(withInsert.includes('@@ -10,1 +12,1 @@'));
        assert.strictEqual(buildPartialPatch('my file.txt', hunks, []), undefined);
    });

    it('reports stale hunk ids', () => {
        const hunks = parseUnifiedDiff(DIFF)[0].hunks;
        assert.deepStrictEqual(findStaleHunks(hunks, [hunks[0].id, 'nope']), ['nope']);
    });

    it('new file hunks and added lines', () => {
        const [hunk] = newFileHunks('a\nTODO b\nc');
        assert.deepStrictEqual([hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines, hunk.newNoEol], [0, 0, 1, 3, true]);
        assert.deepStrictEqual(addedLines([hunk])[1], { line: 2, text: 'TODO b' });
        assert.deepStrictEqual(newFileHunks(''), []);
    });

    it('quotes and unquotes names like git', () => {
        assert.strictEqual(quoteGitPath('a/plain name.txt'), 'a/plain name.txt');
        assert.strictEqual(quoteGitPath('a/tab\there"'), '"a/tab\\there\\""');
        assert.strictEqual(unquoteGitPath('"\\303\\274ber"'), 'über');
        assert.strictEqual(unquoteGitPath(quoteGitPath('x\ny\\z')), 'x\ny\\z');
    });
});
