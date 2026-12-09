import * as assert from 'assert';
import { changeKind, LineChangeLike, lookDecorations, ribbonPath, ribbons, SideGeometry } from './diff-look.js';

const ADDED: LineChangeLike = { originalStartLineNumber: 2, originalEndLineNumber: 0, modifiedStartLineNumber: 3, modifiedEndLineNumber: 4 };
const DELETED: LineChangeLike = { originalStartLineNumber: 6, originalEndLineNumber: 7, modifiedStartLineNumber: 7, modifiedEndLineNumber: 0 };
const MODIFIED: LineChangeLike = {
    originalStartLineNumber: 9, originalEndLineNumber: 9, modifiedStartLineNumber: 8, modifiedEndLineNumber: 9,
    charChanges: [
        {
            originalStartLineNumber: 9, originalStartColumn: 5, originalEndLineNumber: 9, originalEndColumn: 8,
            modifiedStartLineNumber: 8, modifiedStartColumn: 5, modifiedEndLineNumber: 8, modifiedEndColumn: 10
        },
        // Only inserted text on the right: nothing to colour on the left.
        {
            originalStartLineNumber: 9, originalStartColumn: 12, originalEndLineNumber: 9, originalEndColumn: 12,
            modifiedStartLineNumber: 9, modifiedStartColumn: 1, modifiedEndLineNumber: 9, modifiedEndColumn: 20
        }
    ]
};

/** 20 px lines, scrolled by `scroll` px. */
function geometry(scroll: number): SideGeometry {
    return { top: line => (line - 1) * 20 - scroll, bottom: line => line * 20 - scroll };
}

describe('diff look (WebStorm colours and ribbons)', () => {

    it('classifies changes: added, deleted, modified', () => {
        assert.deepStrictEqual([ADDED, DELETED, MODIFIED].map(changeKind), ['added', 'deleted', 'modified']);
    });

    it('colours added and deleted blocks on their side only, changed blocks on both with their words', () => {
        const { original, modified } = lookDecorations([ADDED, DELETED, MODIFIED]);
        assert.deepStrictEqual(original, [
            { kind: 'deleted', word: false, startLine: 6, startColumn: 1, endLine: 7, endColumn: 1 },
            { kind: 'modified', word: false, startLine: 9, startColumn: 1, endLine: 9, endColumn: 1 },
            { kind: 'modified', word: true, startLine: 9, startColumn: 5, endLine: 9, endColumn: 8 }
        ]);
        assert.deepStrictEqual(modified, [
            { kind: 'added', word: false, startLine: 3, startColumn: 1, endLine: 4, endColumn: 1 },
            { kind: 'modified', word: false, startLine: 8, startColumn: 1, endLine: 9, endColumn: 1 },
            { kind: 'modified', word: true, startLine: 8, startColumn: 5, endLine: 8, endColumn: 10 },
            { kind: 'modified', word: true, startLine: 9, startColumn: 1, endLine: 9, endColumn: 20 }
        ]);
    });

    it('ribbons: an empty side is the line between two lines; off-screen changes are skipped', () => {
        assert.deepStrictEqual(ribbons([ADDED, DELETED, MODIFIED], geometry(0), geometry(0), 1000), [
            { kind: 'added', leftTop: 40, leftBottom: 40, rightTop: 40, rightBottom: 80 },
            { kind: 'deleted', leftTop: 100, leftBottom: 140, rightTop: 140, rightBottom: 140 },
            { kind: 'modified', leftTop: 160, leftBottom: 180, rightTop: 140, rightBottom: 180 }
        ]);
        const atTop: LineChangeLike = { originalStartLineNumber: 0, originalEndLineNumber: 0, modifiedStartLineNumber: 1, modifiedEndLineNumber: 1 };
        assert.deepStrictEqual(ribbons([atTop], geometry(0), geometry(0), 100)[0], { kind: 'added', leftTop: 0, leftBottom: 0, rightTop: 0, rightBottom: 20 });
        assert.deepStrictEqual(ribbons([ADDED, DELETED, MODIFIED], geometry(150), geometry(150), 100).map(r => r.kind), ['modified']);
        assert.deepStrictEqual(ribbons([ADDED], geometry(0), geometry(0), 30), []);
    });

    it('ribbon path: curves leave both sides horizontally; an empty side keeps a 1 px edge', () => {
        assert.strictEqual(ribbonPath({ kind: 'modified', leftTop: 10, leftBottom: 30, rightTop: 20, rightBottom: 60 }, 30),
            'M0,10 C15,10 15,20 30,20 L30,60 C15,60 15,30 0,30 Z');
        assert.strictEqual(ribbonPath({ kind: 'added', leftTop: 40, leftBottom: 40, rightTop: 40, rightBottom: 80 }, 20),
            'M0,40 C10,40 10,40 20,40 L20,80 C10,80 10,41 0,41 Z');
    });
});
