import * as assert from 'assert';
import type { GitHunk, GitLineChange } from '../../../common/git-protocol.js';
import { changeCounterText, changeIndexAt, changeRangeOf, targetChangeIndex } from './change-navigation.js';
import {
    adjacentChangeIndex, changeIndexAtLine, describeChange, gutterDecorations, peekAfterLine
} from './gutter-ranges.js';
import { hunkAnchorLine, layoutHunkAnchors } from './hunk-anchors.js';
import {
    decodeRevisionQuery, diffTitle, encodeRevisionQuery, joinRepoPath, relativeRepoPath, resolveDiffSides, revisionLabel
} from './revision-query.js';
import { lineChangeOfDiff, lineChangeOfHunk, rollbackEdit, RollbackDocument, RollbackTextEdit } from './rollback-edit.js';

/** Applies an edit to text split into lines (what Monaco does), for end-to-end checks of rollback. */
function applyEdit(text: string, edit: RollbackTextEdit): string {
    const lines = text.split('\n');
    const offset = (line: number, column: number) => {
        let result = 0;
        for (let index = 0; index < line - 1; index++) {
            result += lines[index].length + 1;
        }
        return result + column - 1;
    };
    return text.substring(0, offset(edit.startLine, edit.startColumn)) + edit.text + text.substring(offset(edit.endLine, edit.endColumn));
}

function docOf(text: string): RollbackDocument {
    const lines = text.split('\n');
    return { lineCount: lines.length, lineLength: line => lines[line - 1].length, eol: '\n' };
}

function change(kind: GitLineChange['kind'], startLine: number, lineCount: number, baseText: string[] = []): GitLineChange {
    return { kind, startLine, lineCount, baseText, baseStart: 1 };
}

describe('revision query', () => {
    it('round-trips through the URI query', () => {
        const query = { repo: '/r', path: 'src/a b.ts', ref: 'HEAD' };
        assert.deepStrictEqual(decodeRevisionQuery(encodeRevisionQuery(query)), query);
    });

    it('rejects foreign queries', () => {
        assert.strictEqual(decodeRevisionQuery(''), undefined);
        assert.strictEqual(decodeRevisionQuery('ref=HEAD'), undefined);
        assert.strictEqual(decodeRevisionQuery('{"repo":"/r","path":"a"}'), undefined);
        assert.strictEqual(decodeRevisionQuery('[1,2]'), undefined);
        assert.strictEqual(decodeRevisionQuery('null'), undefined);
    });

    it('labels revisions and titles diffs', () => {
        assert.strictEqual(revisionLabel('HEAD'), 'HEAD');
        assert.strictEqual(revisionLabel(':'), 'Index');
        assert.strictEqual(revisionLabel('working'), 'Working copy');
        assert.strictEqual(revisionLabel('a41f9c2d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f7'), 'a41f9c2');
        assert.strictEqual(revisionLabel('origin/main'), 'origin/main');
        assert.strictEqual(diffTitle('user.service.ts', 'HEAD', 'working'), 'user.service.ts (HEAD ↔ Working copy)');
    });

    it('fills diff defaults', () => {
        const sides = resolveDiffSides({ repo: '/r', path: 'b.ts', origPath: 'a.ts' });
        assert.deepStrictEqual(sides, { leftRef: 'HEAD', rightRef: 'working', leftPath: 'a.ts', rightPath: 'b.ts', selectHunks: true });
        assert.strictEqual(resolveDiffSides({ repo: '/r', path: 'a', selectHunks: false }).selectHunks, false);
        assert.strictEqual(resolveDiffSides({ repo: '/r', path: 'a', left: 'abc' }).selectHunks, false);
        assert.strictEqual(resolveDiffSides({ repo: '/r', path: 'a', right: 'HEAD', selectHunks: true }).selectHunks, false);
    });

    it('joins and relativizes paths', () => {
        assert.strictEqual(joinRepoPath('/r/', 'a/b.ts'), '/r/a/b.ts');
        assert.strictEqual(relativeRepoPath('/r', '/r/a/b.ts'), 'a/b.ts');
        assert.strictEqual(relativeRepoPath('/r', '/rx/a.ts'), undefined);
        assert.strictEqual(relativeRepoPath('/r', '/r'), undefined);
    });
});

describe('change navigation', () => {
    const changes = [changeRangeOf(3, 5), changeRangeOf(9, 0), changeRangeOf(12, 12)];

    it('converts Monaco ranges (deletions are one line, top deletion is line 1)', () => {
        assert.deepStrictEqual(changes[1], { start: 9, end: 9 });
        assert.deepStrictEqual(changeRangeOf(0, 0), { start: 1, end: 1 });
    });

    it('finds the change at a line', () => {
        assert.strictEqual(changeIndexAt(changes, 4), 0);
        assert.strictEqual(changeIndexAt(changes, 9), 1);
        assert.strictEqual(changeIndexAt(changes, 7), -1);
    });

    it('goes to the next / previous change and wraps', () => {
        assert.strictEqual(targetChangeIndex(changes, 1, 1), 0);
        assert.strictEqual(targetChangeIndex(changes, 4, 1), 1);
        assert.strictEqual(targetChangeIndex(changes, 12, 1), 0);
        assert.strictEqual(targetChangeIndex(changes, 4, -1), 2);
        assert.strictEqual(targetChangeIndex(changes, 10, -1), 1);
        assert.strictEqual(targetChangeIndex(changes, 12, -1), 1);
        assert.strictEqual(targetChangeIndex([], 1, 1), -1);
    });

    it('formats the counter', () => {
        assert.strictEqual(changeCounterText(changes, 9), 'Change 2 of 3');
        assert.strictEqual(changeCounterText(changes, 7), '3 changes');
        assert.strictEqual(changeCounterText([changes[0]], 7), '1 change');
        assert.strictEqual(changeCounterText([], 1), 'No changes');
    });
});

describe('hunk anchors', () => {
    it('anchors a hunk at its first line, a deletion at the line after', () => {
        assert.strictEqual(hunkAnchorLine({ id: 'a', newStart: 4, newLines: 2 }, 10), 4);
        assert.strictEqual(hunkAnchorLine({ id: 'd', newStart: 4, newLines: 0 }, 10), 5);
        assert.strictEqual(hunkAnchorLine({ id: 't', newStart: 0, newLines: 0 }, 10), 1);
        assert.strictEqual(hunkAnchorLine({ id: 'e', newStart: 10, newLines: 0 }, 10), 10);
    });

    it('keeps one checkbox per line', () => {
        const anchors = layoutHunkAnchors([
            { id: 'end2', newStart: 10, newLines: 0 },
            { id: 'd', newStart: 4, newLines: 0 },
            { id: 'm', newStart: 5, newLines: 1 },
            { id: 'end1', newStart: 10, newLines: 1 }
        ], 10);
        assert.deepStrictEqual(anchors.map(a => `${a.hunkId}@${a.line}`).sort(), ['d@5', 'end1@9', 'end2@10', 'm@6'].sort());
    });
});

describe('gutter ranges', () => {
    const changes: GitLineChange[] = [
        change('deleted', 0, 0, ['gone']),
        change('modified', 3, 2, ['old3']),
        change('deleted', 4, 0, ['x', 'y']),
        change('added', 8, 3)
    ];

    it('maps changes to decorations with the e2e classes', () => {
        const specs = gutterDecorations(changes, 10);
        assert.deepStrictEqual(specs.map(s => [s.startLine, s.endLine, s.className]), [
            [1, 1, 'forge-gutter forge-gutter-deleted forge-gutter-deleted-top'],
            [3, 4, 'forge-gutter forge-gutter-modified'],
            [4, 4, 'forge-gutter forge-gutter-deleted'],
            [8, 10, 'forge-gutter forge-gutter-added']
        ]);
    });

    it('clamps to the document', () => {
        const [spec] = gutterDecorations([change('added', 9, 5)], 10);
        assert.deepStrictEqual([spec.startLine, spec.endLine], [9, 10]);
    });

    it('hit-tests a click, a range beats a deletion on the same line', () => {
        assert.strictEqual(changeIndexAtLine(changes, 4, 10), 1);
        assert.strictEqual(changeIndexAtLine(changes, 1, 10), 0);
        assert.strictEqual(changeIndexAtLine(changes, 9, 10), 3);
        assert.strictEqual(changeIndexAtLine(changes, 6, 10), -1);
    });

    it('places the peek below the change', () => {
        assert.strictEqual(peekAfterLine(changes[0], 10), 0);
        assert.strictEqual(peekAfterLine(changes[1], 10), 4);
        assert.strictEqual(peekAfterLine(changes[2], 10), 4);
        assert.strictEqual(peekAfterLine(changes[3], 10), 10);
    });

    it('navigates and describes', () => {
        assert.strictEqual(adjacentChangeIndex(4, 3, 1), 0);
        assert.strictEqual(adjacentChangeIndex(4, 0, -1), 3);
        assert.strictEqual(adjacentChangeIndex(0, 0, 1), -1);
        assert.strictEqual(describeChange(changes[2]), '2 lines deleted');
        assert.strictEqual(describeChange(changes[1]), '2 lines changed');
        assert.strictEqual(describeChange(change('added', 1, 1)), '1 line added');
    });
});

describe('rollback edit', () => {
    function rollback(text: string, c: GitLineChange): string {
        const edit = rollbackEdit(c, docOf(text));
        assert.ok(edit);
        return applyEdit(text, edit);
    }

    it('restores modified lines', () => {
        assert.strictEqual(rollback('a\nB\nC\nd\n', change('modified', 2, 2, ['b'])), 'a\nb\nd\n');
        assert.strictEqual(rollback('a\nB', change('modified', 2, 1, ['b', 'c'])), 'a\nb\nc');
    });

    it('removes added lines in the middle, at the end and the whole file', () => {
        assert.strictEqual(rollback('a\nX\nY\nb\n', change('added', 2, 2)), 'a\nb\n');
        assert.strictEqual(rollback('a\nX\n', change('added', 2, 1)), 'a\n');
        assert.strictEqual(rollback('a\nX', change('added', 2, 1)), 'a');
        assert.strictEqual(rollback('X\nY', change('added', 1, 2)), '');
    });

    it('re-inserts deleted lines at the top, in the middle and at the end', () => {
        assert.strictEqual(rollback('b\nc\n', change('deleted', 0, 0, ['a'])), 'a\nb\nc\n');
        assert.strictEqual(rollback('a\nd\n', change('deleted', 1, 0, ['b', 'c'])), 'a\nb\nc\nd\n');
        assert.strictEqual(rollback('a\nb', change('deleted', 2, 0, ['c'])), 'a\nb\nc');
    });

    it('builds changes from hunks and Monaco line changes', () => {
        const hunk: GitHunk = { id: 'h', oldStart: 2, oldLines: 1, newStart: 2, newLines: 2, oldText: ['b'], newText: ['B', 'C'] };
        assert.deepStrictEqual(lineChangeOfHunk(hunk), { kind: 'modified', startLine: 2, lineCount: 2, baseText: ['b'], baseStart: 2 });
        const added = lineChangeOfHunk({ ...hunk, oldLines: 0, oldText: [] });
        assert.strictEqual(added.kind, 'added');
        const deleted = lineChangeOfHunk({ ...hunk, newStart: 1, newLines: 0, newText: [] });
        assert.deepStrictEqual([deleted.kind, deleted.startLine, deleted.baseText], ['deleted', 1, ['b']]);

        const original = ['a', 'b', 'c'];
        const fromDiff = lineChangeOfDiff(2, 3, 2, 2, line => original[line - 1]);
        assert.deepStrictEqual([fromDiff.kind, fromDiff.baseText, fromDiff.lineCount], ['modified', ['b', 'c'], 1]);
        assert.strictEqual(lineChangeOfDiff(1, 0, 2, 3, line => original[line - 1]).kind, 'added');
        assert.deepStrictEqual(lineChangeOfDiff(2, 2, 1, 0, line => original[line - 1]).baseText, ['b']);
    });
});
