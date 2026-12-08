import * as assert from 'assert';
import type { GitMergeChunk } from '../git-advanced-protocol.js';
import { detectEol, diff3Texts, fromMergeText, toMergeText } from './diff3.js';

const text = (...lines: string[]): string => lines.map(line => `${line}\n`).join('');

/** Chunks cover each text from its first to its last line, in order, without gaps. */
function assertCovers(chunks: readonly GitMergeChunk[], base?: string, ours?: string, theirs?: string): void {
    for (const [side, content] of [['base', base], ['ours', ours], ['theirs', theirs]] as const) {
        let line = 1;
        for (const chunk of chunks) {
            assert.strictEqual(chunk[side].start, line, `${side} contiguous at ${JSON.stringify(chunk)}`);
            assert.ok(chunk[side].end >= chunk[side].start);
            line = chunk[side].end;
        }
        assert.strictEqual(line - 1, toMergeText(content).lines.length, `${side} fully covered`);
    }
}

/** Auto-merge the way the tests read: non-conflicting changes applied, conflicts as <<< ours ||| theirs >>>. */
function merged(base: string | undefined, ours: string | undefined, theirs: string | undefined): string {
    const chunks = diff3Texts(base, ours, theirs);
    assertCovers(chunks, base, ours, theirs);
    const b = toMergeText(base).lines;
    const o = toMergeText(ours).lines;
    const t = toMergeText(theirs).lines;
    const out: string[] = [];
    for (const chunk of chunks) {
        const slice = (lines: readonly string[], range: { start: number; end: number }) => lines.slice(range.start - 1, range.end - 1);
        switch (chunk.kind) {
            case 'unchanged': out.push(...slice(b, chunk.base)); break;
            case 'ours':
            case 'both-same': out.push(...slice(o, chunk.ours)); break;
            case 'theirs': out.push(...slice(t, chunk.theirs)); break;
            case 'conflict': out.push('<<<', ...slice(o, chunk.ours), '|||', ...slice(t, chunk.theirs), '>>>'); break;
        }
    }
    return out.join(',');
}

const kinds = (base: string | undefined, ours: string | undefined, theirs: string | undefined): string[] =>
    diff3Texts(base, ours, theirs).map(chunk => chunk.kind);

describe('diff3', () => {

    it('keeps identical texts as one unchanged chunk', () => {
        const base = text('a', 'b', 'c');
        assert.deepStrictEqual(diff3Texts(base, base, base), [
            { kind: 'unchanged', base: { start: 1, end: 4 }, ours: { start: 1, end: 4 }, theirs: { start: 1, end: 4 } }
        ]);
    });

    it('returns nothing for three empty texts', () => {
        assert.deepStrictEqual(diff3Texts('', undefined, ''), []);
    });

    it('merges non-overlapping changes of both sides', () => {
        const base = text('1', '2', '3', '4', '5', '6', '7');
        const ours = text('1', 'TWO', '3', '4', '5', '6', '7');
        const theirs = text('1', '2', '3', '4', '5', 'SIX', '7');
        assert.deepStrictEqual(kinds(base, ours, theirs), ['unchanged', 'ours', 'unchanged', 'theirs', 'unchanged']);
        assert.strictEqual(merged(base, ours, theirs), '1,TWO,3,4,5,SIX,7');
        const chunks = diff3Texts(base, ours, theirs);
        assert.deepStrictEqual(chunks[1], { kind: 'ours', base: { start: 2, end: 3 }, ours: { start: 2, end: 3 }, theirs: { start: 2, end: 3 } });
        assert.deepStrictEqual(chunks[3], { kind: 'theirs', base: { start: 6, end: 7 }, ours: { start: 6, end: 7 }, theirs: { start: 6, end: 7 } });
    });

    it('keeps changes on adjacent lines apart', () => {
        const base = text('1', '2', '3', '4');
        const ours = text('1', 'TWO', '3', '4');
        const theirs = text('1', '2', 'THREE', '4');
        assert.deepStrictEqual(kinds(base, ours, theirs), ['unchanged', 'ours', 'theirs', 'unchanged']);
        assert.strictEqual(merged(base, ours, theirs), '1,TWO,THREE,4');
    });

    it('treats identical changes on both sides as both-same', () => {
        const base = text('1', '2', '3');
        const same = text('1', 'X', 'Y', '3');
        assert.deepStrictEqual(kinds(base, same, same), ['unchanged', 'both-same', 'unchanged']);
        assert.strictEqual(merged(base, same, same), '1,X,Y,3');
    });

    it('reports overlapping different changes as one conflict', () => {
        const base = text('1', '2', '3', '4', '5');
        const ours = text('1', 'A', 'B', '4', '5');
        const theirs = text('1', '2', 'C', 'D', '5');
        assert.deepStrictEqual(kinds(base, ours, theirs), ['unchanged', 'conflict', 'unchanged']);
        assert.strictEqual(merged(base, ours, theirs), '1,<<<,A,B,4,|||,2,C,D,>>>,5');
        const conflict = diff3Texts(base, ours, theirs)[1];
        assert.deepStrictEqual(conflict.base, { start: 2, end: 5 });
        assert.deepStrictEqual(conflict.ours, { start: 2, end: 5 });
        assert.deepStrictEqual(conflict.theirs, { start: 2, end: 5 });
    });

    it('conflicts on insertions at the same place, unless they are equal', () => {
        const base = text('1', '2');
        assert.strictEqual(merged(base, text('1', 'X', '2'), text('1', 'Y', '2')), '1,<<<,X,|||,Y,>>>,2');
        assert.strictEqual(merged(base, text('1', 'X', '2'), text('1', 'X', '2')), '1,X,2');
        // An insertion next to the other side's modification: the order would be a guess.
        assert.strictEqual(merged(text('1', '2', '3'), text('1', 'X', '2', '3'), text('1', 'TWO', '3')), '1,<<<,X,2,|||,TWO,>>>,3');
    });

    it('handles deletions on one side and on both', () => {
        const base = text('1', '2', '3', '4');
        assert.strictEqual(merged(base, text('1', '3', '4'), base), '1,3,4');
        const chunks = diff3Texts(base, text('1', '3', '4'), base);
        assert.deepStrictEqual(chunks[1], { kind: 'ours', base: { start: 2, end: 3 }, ours: { start: 2, end: 2 }, theirs: { start: 2, end: 3 } });
        assert.strictEqual(merged(base, text('1', '4'), text('1', '4')), '1,4');
        assert.strictEqual(merged(base, text('1', '4'), text('1', 'X', '3', '4')), '1,<<<,|||,X,3,>>>,4');
        // Deleted everything on one side, untouched on the other.
        assert.strictEqual(merged(base, '', base), '');
        assert.deepStrictEqual(kinds(base, undefined, base), ['ours']);
    });

    it('add/add: empty base, different and equal contents', () => {
        assert.deepStrictEqual(kinds(undefined, text('a', 'b'), text('a', 'c')), ['conflict']);
        assert.strictEqual(merged(undefined, text('a', 'b'), text('a', 'c')), '<<<,a,b,|||,a,c,>>>');
        assert.deepStrictEqual(kinds(undefined, text('a'), text('a')), ['both-same']);
        assert.deepStrictEqual(kinds(undefined, text('a'), undefined), ['ours']);
    });

    it('sees a missing final newline as a change of the last line', () => {
        const base = text('1', '2');
        assert.deepStrictEqual(kinds(base, '1\n2', base), ['unchanged', 'ours']);
        assert.deepStrictEqual(kinds(base, '1\n2', '1\n2'), ['unchanged', 'both-same']);
        // One side drops the newline, the other changes the last line: conflict.
        assert.deepStrictEqual(kinds(base, '1\n2', text('1', 'TWO')), ['unchanged', 'conflict']);
        // Appending after a last line without a newline changes that line too.
        assert.deepStrictEqual(kinds('1\n2', text('1', '2', '3'), '1\n2'), ['unchanged', 'ours']);
    });

    it('maps line numbers through earlier changes of different length', () => {
        const base = text('1', '2', '3', '4', '5', '6');
        const ours = text('0', '0', '0', '1', '2', '3', '4', '5', '6');
        const theirs = text('1', '2', '3', '4', '5', 'SIX');
        const chunks = diff3Texts(base, ours, theirs);
        assert.deepStrictEqual(chunks.map(c => c.kind), ['ours', 'unchanged', 'theirs']);
        assert.deepStrictEqual(chunks[2], { kind: 'theirs', base: { start: 6, end: 7 }, ours: { start: 9, end: 10 }, theirs: { start: 6, end: 7 } });
        assert.strictEqual(merged(base, ours, theirs), '0,0,0,1,2,3,4,5,SIX');
    });

    it('joins a chain of overlapping hunks into one conflict', () => {
        const base = text('1', '2', '3', '4', '5', '6', '7');
        const ours = text('1', 'A', 'A', '4', 'B', 'B', '7');
        const theirs = text('1', '2', 'C', 'C', 'C', '6', '7');
        assert.deepStrictEqual(kinds(base, ours, theirs), ['unchanged', 'conflict', 'unchanged']);
    });

    it('text helpers round-trip and detect the line terminator', () => {
        assert.deepStrictEqual(toMergeText('a\r\nb'), { lines: ['a', 'b'], finalNewline: false });
        assert.deepStrictEqual(toMergeText('a\n'), { lines: ['a'], finalNewline: true });
        assert.deepStrictEqual(toMergeText(''), { lines: [], finalNewline: false });
        assert.strictEqual(fromMergeText(toMergeText('a\r\nb\r\n'), '\r\n'), 'a\r\nb\r\n');
        assert.strictEqual(fromMergeText(toMergeText('\n'), '\n'), '\n');
        assert.strictEqual(detectEol(undefined, 'a\r\nb'), '\r\n');
        assert.strictEqual(detectEol('one line', 'a\nb'), '\n');
        assert.strictEqual(detectEol(''), '\n');
    });
});
