import * as assert from 'assert';
import { decodeHistoryCursor, encodeHistoryCursor, parseFileHistory } from './file-history-parser.js';

const RS = '\x1e';
const US = '\x1f';

function record(oid: string, parents: string, author: string, time: number, subject: string, status: string[] | undefined): string {
    const header = `${RS}${[oid, oid.substring(0, 7), parents, author, `${author.toLowerCase()}@x`, String(time), subject].join(US)}\0`;
    return status ? `${header}\n${status.join('\0')}\0` : `${header}\n`;
}

const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const C3 = '3'.repeat(40);
const C4 = '4'.repeat(40);
const M = '5'.repeat(40);

describe('file-history-parser', () => {

    it('parses commits, kinds and follows renames backwards', () => {
        const output = [
            record(C4, C3, 'Carol', 400, 'fourth', ['M', 'src/b.ts']),
            record(C3, C2, 'Alice', 300, 'move it', ['R100', 'a.ts', 'src/b.ts']),
            record(M, `${C1} ${C2}`, 'Alice', 250, 'Merge branch x', undefined),
            record(C2, C1, 'Bob', 200, 'second', ['M', 'a.ts']),
            record(C1, '', 'Alice', 100, 'first', ['A', 'a.ts'])
        ].join('');
        const entries = parseFileHistory(output, 'src/b.ts');
        assert.deepStrictEqual(entries.map(e => [e.commit.shortOid, e.kind, e.path, e.origPath]), [
            ['4444444', 'modified', 'src/b.ts', undefined],
            ['3333333', 'renamed', 'src/b.ts', 'a.ts'],
            ['5555555', 'modified', 'a.ts', undefined],
            ['2222222', 'modified', 'a.ts', undefined],
            ['1111111', 'added', 'a.ts', undefined]
        ]);
        const first = entries[4].commit;
        assert.deepStrictEqual(first.parents, []);
        assert.deepStrictEqual(first.refs, []);
        assert.strictEqual(first.date, 100_000);
        assert.strictEqual(first.author, 'Alice');
        assert.strictEqual(first.authorEmail, 'alice@x');
        assert.strictEqual(first.subject, 'first');
        assert.deepStrictEqual(entries[2].commit.parents, [C1, C2]);
        assert.ok(!('origPath' in entries[0]));
    });

    it('keeps odd characters of subjects and paths', () => {
        const output = record(C1, '', 'A', 1, `a${US}b: ü`, ['M', 'dir with space/ä.ts']);
        const [entry] = parseFileHistory(output, 'dir with space/ä.ts');
        assert.strictEqual(entry.commit.subject, `a${US}b: ü`);
        assert.strictEqual(entry.path, 'dir with space/ä.ts');
    });

    it('copies and type changes', () => {
        const output = record(C2, C1, 'A', 2, 'copy', ['C75', 'x.ts', 'y.ts']) + record(C1, '', 'A', 1, 'type', ['T', 'x.ts']);
        assert.deepStrictEqual(parseFileHistory(output, 'y.ts').map(e => [e.kind, e.path, e.origPath]), [
            ['copied', 'y.ts', 'x.ts'],
            ['typechange', 'x.ts', undefined]
        ]);
    });

    it('ignores garbage and empty output', () => {
        assert.deepStrictEqual(parseFileHistory('', 'a'), []);
        assert.deepStrictEqual(parseFileHistory(`${RS}not a commit\0\n`, 'a'), []);
    });

    it('cursor round trip', () => {
        assert.strictEqual(decodeHistoryCursor(undefined), 0);
        assert.strictEqual(decodeHistoryCursor(encodeHistoryCursor(500)), 500);
        assert.throws(() => decodeHistoryCursor('bogus'));
    });
});
