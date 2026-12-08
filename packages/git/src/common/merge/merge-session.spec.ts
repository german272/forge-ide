import * as assert from 'assert';
import { diff3Texts, fromMergeText, MergeText, toMergeText } from './diff3.js';
import { applyLineEdit, LineEdit, MergeSession, minimalReplace } from './merge-session.js';

const text = (...lines: string[]): string => lines.map(line => `${line}\n`).join('');

/** A session plus the result text, kept in sync the way the editor widget does it. */
class Harness {
    readonly session: MergeSession;
    result: MergeText;

    constructor(readonly base: string | undefined, readonly ours: string | undefined, readonly theirs: string | undefined) {
        this.session = new MergeSession({ base, ours, theirs, chunks: diff3Texts(base, ours, theirs) });
        this.result = this.session.initialResult;
    }

    get text(): string {
        return fromMergeText(this.result, '\n');
    }

    perform(edits: readonly (LineEdit | undefined)[]): void {
        for (const edit of edits) {
            if (edit) {
                this.result = applyLineEdit(this.result, edit);
            }
        }
    }

    apply(index: number, side: 'ours' | 'theirs'): void {
        this.perform([this.session.apply(index, side)]);
    }

    /** Lines of a chunk in the result now. */
    chunkText(index: number): string {
        const range = this.session.chunks[index].result;
        return this.result.lines.slice(range.start, range.end).join(',');
    }

    conflictIndex(): number {
        return this.session.chunks.findIndex(chunk => chunk.kind === 'conflict');
    }
}

describe('MergeSession', () => {

    const base = text('1', '2', '3', '4', '5', '6', '7', '8');
    const ours = text('1', 'TWO', '3', '4', 'A', '6', '7', '8');
    const theirs = text('1', '2', '3', '4', 'B', '6', '7', 'EIGHT', 'NINE');

    it('starts from the base with every change pending', () => {
        const h = new Harness(base, ours, theirs);
        assert.strictEqual(h.text, base);
        assert.deepStrictEqual(h.session.chunks.map(c => c.kind), ['unchanged', 'ours', 'unchanged', 'conflict', 'unchanged', 'theirs']);
        assert.strictEqual(h.session.conflictsLeft, 1);
        assert.strictEqual(h.session.changesLeft, 2);
        const conflict = h.session.chunks[3];
        assert.ok(h.session.canApply(conflict, 'ours') && h.session.canApply(conflict, 'theirs'));
        assert.ok(!h.session.canApply(h.session.chunks[1], 'theirs'), 'theirs did not change chunk 1');
        assert.ok(!h.session.canApply(h.session.chunks[0], 'ours'), 'unchanged chunks have no actions');
    });

    it('applies all non-conflicting changes, then a conflict side', () => {
        const h = new Harness(base, ours, theirs);
        assert.strictEqual(h.session.countNonConflicting('all'), 2);
        assert.strictEqual(h.session.countNonConflicting('ours'), 1);
        h.perform(h.session.applyNonConflicting('all'));
        assert.strictEqual(h.text, text('1', 'TWO', '3', '4', '5', '6', '7', 'EIGHT', 'NINE'));
        assert.strictEqual(h.session.changesLeft, 0);
        assert.strictEqual(h.session.conflictsLeft, 1);
        h.apply(3, 'ours');
        assert.strictEqual(h.text, text('1', 'TWO', '3', '4', 'A', '6', '7', 'EIGHT', 'NINE'));
        assert.strictEqual(h.session.conflictsLeft, 0);
        assert.strictEqual(h.session.unresolvedCount, 0);
    });

    it('applies only one side\'s non-conflicting changes', () => {
        const h = new Harness(base, ours, theirs);
        h.perform(h.session.applyNonConflicting('theirs'));
        assert.strictEqual(h.text, text('1', '2', '3', '4', '5', '6', '7', 'EIGHT', 'NINE'));
        assert.strictEqual(h.session.changesLeft, 1);
        h.perform(h.session.applyNonConflicting('ours'));
        assert.strictEqual(h.text, text('1', 'TWO', '3', '4', '5', '6', '7', 'EIGHT', 'NINE'));
    });

    it('appends the second side of a conflict after the first', () => {
        const h = new Harness(base, ours, theirs);
        const index = h.conflictIndex();
        h.apply(index, 'theirs');
        assert.strictEqual(h.chunkText(index), 'B');
        const conflict = h.session.chunks[index];
        assert.ok(h.session.isResolved(conflict));
        assert.ok(h.session.isAppend(conflict, 'ours'));
        assert.ok(h.session.canApply(conflict, 'ours'));
        h.apply(index, 'ours');
        assert.strictEqual(h.chunkText(index), 'B,A');
        assert.ok(!h.session.canApply(h.session.chunks[index], 'ours'));
        assert.ok(!h.session.canApply(h.session.chunks[index], 'theirs'));
        // Later chunks moved by one line.
        h.apply(5, 'theirs');
        assert.strictEqual(h.text, text('1', '2', '3', '4', 'B', 'A', '6', '7', 'EIGHT', 'NINE'));
    });

    it('ignoring resolves non-conflicting changes; a conflict needs both sides ignored', () => {
        const h = new Harness(base, ours, theirs);
        assert.ok(h.session.ignore(1, 'ours'));
        assert.ok(h.session.isResolved(h.session.chunks[1]));
        assert.ok(!h.session.canApply(h.session.chunks[1], 'ours'));
        const index = h.conflictIndex();
        h.session.ignore(index, 'ours');
        assert.strictEqual(h.session.conflictsLeft, 1);
        h.session.ignore(index, 'theirs');
        assert.strictEqual(h.session.conflictsLeft, 0);
        assert.strictEqual(h.text, base);
        assert.ok(!h.session.ignore(index, 'theirs'), 'already ignored');
    });

    it('both-same chunks resolve from either side at once', () => {
        const same = text('1', 'X', '3');
        const h = new Harness(text('1', '2', '3'), same, same);
        assert.deepStrictEqual(h.session.chunks.map(c => c.kind), ['unchanged', 'both-same', 'unchanged']);
        h.apply(1, 'theirs');
        assert.strictEqual(h.text, same);
        assert.ok(!h.session.canApply(h.session.chunks[1], 'ours'));
        assert.strictEqual(h.session.unresolvedCount, 0);
    });

    it('keeps final newline state at the end of the file', () => {
        const h = new Harness(text('1', '2'), '1\nTWO', text('1', '2'));
        h.perform(h.session.applyNonConflicting('all'));
        assert.strictEqual(h.text, '1\nTWO');
        const added = new Harness('a', text('a', 'b'), 'a');
        added.perform(added.session.applyNonConflicting('all'));
        assert.strictEqual(added.text, text('a', 'b'));
        const empty = new Harness(undefined, text('x', 'y'), text('x', 'z'));
        assert.strictEqual(empty.text, '');
        empty.apply(0, 'ours');
        assert.strictEqual(empty.text, text('x', 'y'));
        empty.apply(0, 'theirs');
        assert.strictEqual(empty.text, text('x', 'y', 'x', 'z'));
    });

    it('tracks chunk ranges through user edits', () => {
        const h = new Harness(base, ours, theirs);
        const index = h.conflictIndex();
        assert.deepStrictEqual(h.session.chunks[index].result, { start: 4, end: 5 });
        // Two lines typed on line 1 (0-based): line 1 became three lines.
        h.session.onResultEdit(1, 1, 3);
        assert.deepStrictEqual(h.session.chunks[1].result, { start: 1, end: 4 });
        assert.deepStrictEqual(h.session.chunks[index].result, { start: 6, end: 7 });
        // Enter at the end of the conflict's line: the conflict grows.
        h.session.onResultEdit(6, 6, 2);
        assert.deepStrictEqual(h.session.chunks[index].result, { start: 6, end: 8 });
        assert.deepStrictEqual(h.session.chunks[index + 1].result, { start: 8, end: 10 });
        // Lines 2..7 deleted into one line: chunks inside collapse, ranges stay contiguous.
        h.session.onResultEdit(2, 7, 1);
        const ranges = h.session.chunks.map(chunk => chunk.result);
        for (let i = 1; i < ranges.length; i++) {
            assert.strictEqual(ranges[i].start, ranges[i - 1].end, 'contiguous');
        }
        assert.strictEqual(ranges[ranges.length - 1].end, 6);
    });

    it('navigates unresolved chunks with wrap-around', () => {
        const h = new Harness(base, ours, theirs);
        assert.strictEqual(h.session.findNext(-1, 1), 1);
        assert.strictEqual(h.session.findNext(1, 1), 3);
        assert.strictEqual(h.session.findNext(7, 1), 1, 'wraps');
        assert.strictEqual(h.session.findNext(4, -1), 1);
        assert.strictEqual(h.session.findNext(0, -1), 5, 'wraps backwards');
        h.perform(h.session.applyNonConflicting('all'));
        assert.strictEqual(h.session.findNext(0, 1), 3);
        h.apply(3, 'ours');
        assert.strictEqual(h.session.findNext(0, 1), undefined);
    });

    it('maps lines between panes for synchronized scrolling', () => {
        const h = new Harness(text('1', '2', '3', '4'), text('1', 'A', 'B', 'C', 'D', '3', '4'), text('1', '2', '3', '4'));
        // Chunks: unchanged [0,1) | ours: base [1,2) ↔ ours [1,5) | unchanged base [2,4) ↔ ours [5,7).
        assert.strictEqual(h.session.mapLine('ours', 'result', 0), 0);
        assert.strictEqual(h.session.mapLine('ours', 'result', 3), 1.5);
        assert.strictEqual(h.session.mapLine('ours', 'theirs', 5), 2);
        assert.strictEqual(h.session.mapLine('result', 'ours', 2.5), 5.5);
        assert.strictEqual(h.session.mapLine('result', 'ours', 10), 13, 'past the end');
        assert.strictEqual(h.session.mapLine('theirs', 'theirs', 7), 7);
    });

    it('applyLineEdit and minimalReplace', () => {
        assert.deepStrictEqual(applyLineEdit(toMergeText('a\nb'), { start: 1, end: 2, lines: ['B'], finalNewline: true }), { lines: ['a', 'B'], finalNewline: true });
        assert.deepStrictEqual(applyLineEdit(toMergeText('a\nb\n'), { start: 0, end: 1, lines: [], finalNewline: false }), { lines: ['b'], finalNewline: true });
        assert.deepStrictEqual(applyLineEdit(toMergeText('a\n'), { start: 0, end: 1, lines: [] }), { lines: [], finalNewline: false });
        assert.deepStrictEqual(minimalReplace('abcdef', 'abXYef'), { start: 2, end: 4, text: 'XY' });
        assert.deepStrictEqual(minimalReplace('aaa', 'aaaa'), { start: 3, end: 3, text: 'a' });
        assert.deepStrictEqual(minimalReplace('same', 'same'), { start: 4, end: 4, text: '' });
    });
});
