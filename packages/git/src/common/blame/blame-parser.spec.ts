import * as assert from 'assert';
import { NOT_COMMITTED_YET, allUncommittedBlame, gitLineCount, parseBlamePorcelain } from './blame-parser.js';

const A = 'e398cd0dfb11b6e6af2bc38e00e3cb76942cf8b4';
const B = 'f029edaae36b00a0a25a97fcee1c4508b01cfd64';
const ZERO = '0'.repeat(40);

function commitInfo(author: string, mail: string, time: number, summary: string, extra: string[] = []): string[] {
    return [
        `author ${author}`, `author-mail <${mail}>`, `author-time ${time}`, 'author-tz +0100',
        `committer ${author}`, `committer-mail <${mail}>`, `committer-time ${time}`, 'committer-tz +0100',
        `summary ${summary}`, ...extra
    ];
}

describe('blame-parser', () => {

    it('parses distinct commits and a commit index per line', () => {
        const output = [
            `${A} 1 1 1`, ...commitInfo('Alice', 'alice@x', 1700000000, 'first commit', ['boundary']), 'filename a.txt', '\tone',
            `${B} 2 2 1`, ...commitInfo('Bob Smith', 'bob@x', 1700000100, 'second: change', [`previous ${A} a.txt`]), 'filename a.txt', '\tTWO',
            `${A} 3 3 1`, '\tthree',
            `${B} 4 4 2`, '\tfour',
            `${B} 5 5`, '\t\tindented with author-time 12',
            ''
        ].join('\n');
        const blame = parseBlamePorcelain(output, '/repo', 'a.txt');
        assert.strictEqual(blame.repo, '/repo');
        assert.strictEqual(blame.path, 'a.txt');
        assert.deepStrictEqual(blame.lines, [0, 1, 0, 1, 1]);
        assert.deepStrictEqual(blame.commits.map(c => [c.oid, c.shortOid, c.author, c.authorEmail, c.date, c.subject, c.uncommitted]), [
            [A, 'e398cd0', 'Alice', 'alice@x', 1700000000000, 'first commit', false],
            [B, 'f029eda', 'Bob Smith', 'bob@x', 1700000100000, 'second: change', false]
        ]);
    });

    it('maps the zero id to an uncommitted pseudo commit', () => {
        const output = [
            `${ZERO} 1 1 1`, ...commitInfo('External file (--contents)', 'external.file', 1700000500, 'Version of a.txt from standard input'),
            'filename a.txt', '\tnew line',
            `${A} 1 2 1`, ...commitInfo('Alice', 'alice@x', 1700000000, 'first'), 'filename a.txt', '\tone',
            ''
        ].join('\n');
        const blame = parseBlamePorcelain(output, '/repo', 'a.txt');
        assert.deepStrictEqual(blame.lines, [0, 1]);
        const uncommitted = blame.commits[0];
        assert.strictEqual(uncommitted.uncommitted, true);
        assert.strictEqual(uncommitted.author, NOT_COMMITTED_YET);
        assert.strictEqual(uncommitted.subject, '');
        assert.strictEqual(uncommitted.date, 1700000500000);
    });

    it('content lines that look like headers or keys are content', () => {
        const output = [
            `${A} 1 1 1`, ...commitInfo('Alice', 'alice@x', 1, 's'), 'filename a.txt', `\t${B} 1 1 1`,
            `${A} 2 2`, '\tauthor Mallory',
            ''
        ].join('\n');
        const blame = parseBlamePorcelain(output, '/r', 'a.txt');
        assert.deepStrictEqual(blame.lines, [0, 0]);
        assert.strictEqual(blame.commits.length, 1);
        assert.strictEqual(blame.commits[0].author, 'Alice');
    });

    it('accepts SHA-256 ids and fills unreported lines with an uncommitted commit', () => {
        const long = 'a'.repeat(64);
        const output = [`${long} 1 2 1`, ...commitInfo('Alice', 'a@x', 1, 's'), 'filename a.txt', '\tline 2', ''].join('\n');
        const blame = parseBlamePorcelain(output, '/r', 'a.txt', 42);
        assert.deepStrictEqual(blame.lines, [1, 0]);
        assert.strictEqual(blame.commits[0].shortOid, 'aaaaaaa');
        assert.strictEqual(blame.commits[1].uncommitted, true);
        assert.strictEqual(blame.commits[1].date, 42);
    });

    it('empty output = empty blame', () => {
        assert.deepStrictEqual(parseBlamePorcelain('', '/r', 'a'), { repo: '/r', path: 'a', commits: [], lines: [] });
    });

    it('counts lines like git', () => {
        assert.strictEqual(gitLineCount(''), 0);
        assert.strictEqual(gitLineCount('a'), 1);
        assert.strictEqual(gitLineCount('a\n'), 1);
        assert.strictEqual(gitLineCount('a\nb'), 2);
        assert.strictEqual(gitLineCount('a\r\nb\r\n'), 2);
        assert.strictEqual(gitLineCount('\n\n'), 2);
    });

    it('all-uncommitted blame', () => {
        const blame = allUncommittedBlame('/r', 'x', 3, 7);
        assert.deepStrictEqual(blame.lines, [0, 0, 0]);
        assert.strictEqual(blame.commits.length, 1);
        assert.ok(blame.commits[0].uncommitted);
        assert.deepStrictEqual(allUncommittedBlame('/r', 'x', 0).commits, []);
    });
});
