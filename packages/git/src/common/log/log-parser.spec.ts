import * as assert from 'assert';
import { filterKey, hasGraph, hashLogArgs, isHashQuery, logArgs, normalizeFilter } from './log-args.js';
import {
    parseCommitDetails, parseContainingBranches, parseDecorations, parseGraphRecords, parseHeadFile, parseLogRecords, parseShortlog, toLogCommit
} from './log-parser.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const T = 'f'.repeat(40);

describe('log parser', () => {

    it('parses `git log -z` records (parents, dates, subjects with separators)', () => {
        const output = [
            `${A}\x1f${B} ${C}\x1fAnn\x1fann@x.io\x1f1700000000\x1fMerge branch 'x'`,
            `\n${B}\x1f${C}\x1fBob\x1fbob@x.io\x1f1700000001\x1fodd \x1f subject`,
            `${C}\x1f\x1fAnn\x1fann@x.io\x1f1600000000\x1f`,
            ''
        ].join('\0');
        const commits = parseLogRecords(output);
        assert.strictEqual(commits.length, 3);
        assert.deepStrictEqual(commits[0].parents, [B, C]);
        assert.strictEqual(commits[0].date, 1_700_000_000_000);
        assert.strictEqual(commits[1].subject, 'odd \x1f subject');
        assert.deepStrictEqual(commits[2].parents, []);
        assert.strictEqual(commits[2].subject, '');
        assert.deepStrictEqual(parseGraphRecords(`${A}\x1f${B}\0\n${B}\x1f\0`), [{ oid: A, parents: [B] }, { oid: B, parents: [] }]);
    });

    it('reads HEAD and decorations: current branch first, annotated tags peeled, symrefs skipped', () => {
        assert.deepStrictEqual(parseHeadFile('ref: refs/heads/feature/x\n'), { branch: 'feature/x' });
        assert.deepStrictEqual(parseHeadFile(`${A}\n`), { oid: A });
        assert.deepStrictEqual(parseHeadFile('garbage'), {});
        const output = [
            `refs/heads/main\0${A}\0\0`,
            `refs/heads/dev\0${A}\0\0`,
            `refs/remotes/origin/HEAD\0${A}\0\0refs/remotes/origin/main`,
            `refs/remotes/origin/main\0${A}\0\0`,
            `refs/tags/v1\0${T}\0${B}\0`,
            `refs/tags/light\0${A}\0\0`,
            ''
        ].join('\n');
        const decorations = parseDecorations(output, { branch: 'main' });
        assert.strictEqual(decorations.headOid, A);
        assert.deepStrictEqual(decorations.byOid.get(A), [
            { name: 'main', type: 'local', head: true },
            { name: 'dev', type: 'local' },
            { name: 'origin/main', type: 'remote' },
            { name: 'light', type: 'tag' }
        ]);
        assert.deepStrictEqual(decorations.byOid.get(B), [{ name: 'v1', type: 'tag' }]);
        assert.ok(!decorations.byOid.has(T));

        const detached = parseDecorations(output, { oid: B });
        assert.strictEqual(detached.headOid, B);
        const commit = toLogCommit({ oid: B, parents: [], author: 'a', authorEmail: 'e', date: 1, subject: 's' }, detached);
        assert.strictEqual(commit.isHead, true);
        assert.strictEqual(commit.shortOid, 'bbbbbbbb');
        assert.strictEqual(toLogCommit({ oid: C, parents: [], author: 'a', authorEmail: 'e', date: 1, subject: 's' }, detached).isHead, undefined);
    });

    it('parses commit details with a multi-line message and renames', () => {
        const output = `${A}\x1f${B}\x1fAnn\x1fann@x.io\x1f1700000000\x1fCid\x1fcid@x.io\x1f1700000100\x1fSubject\n\nBody line\n\x1e\0\0\nM\0src/a.ts\0R087\0old.ts\0new.ts\0A\0added.ts\0`;
        const details = parseCommitDetails(output);
        assert.ok(details);
        assert.strictEqual(details.message, 'Subject\n\nBody line');
        assert.strictEqual(details.committer, 'Cid');
        assert.strictEqual(details.commitDate, 1_700_000_100_000);
        assert.deepStrictEqual(details.parents, [B]);
        assert.deepStrictEqual(details.changes.map(c => [c.kind, c.path, c.origPath]), [
            ['modified', 'src/a.ts', undefined], ['renamed', 'new.ts', 'old.ts'], ['added', 'added.ts', undefined]
        ]);
        const empty = parseCommitDetails(`${A}\x1f\x1fAnn\x1fa@x\x1f1\x1fAnn\x1fa@x\x1f1\x1froot\n\x1e\0`);
        assert.deepStrictEqual(empty?.changes, []);
        assert.deepStrictEqual(empty?.parents, []);
        assert.strictEqual(parseCommitDetails('nonsense'), undefined);
    });

    it('parses shortlog authors (most active first, capped) and containing branches', () => {
        const shortlog = '     3\tAnn <ann@x.io>\n    10\tBob Smith <bob@x.io>\n     1\tNo Mail <>\nbroken\n';
        assert.deepStrictEqual(parseShortlog(shortlog, 10), [
            { name: 'Bob Smith', email: 'bob@x.io' }, { name: 'Ann', email: 'ann@x.io' }, { name: 'No Mail', email: '' }
        ]);
        assert.strictEqual(parseShortlog(shortlog, 1).length, 1);
        const branches = 'refs/remotes/origin/main\0\nrefs/heads/zeta\0\nrefs/heads/alpha\0\nrefs/remotes/origin/HEAD\0refs/remotes/origin/main\n(HEAD detached at 123)\0\n';
        assert.deepStrictEqual(parseContainingBranches(branches), ['alpha', 'zeta', 'origin/main']);
    });
});

describe('log args', () => {

    it('normalizes filters (blanks dropped, paths cleaned) and keys them', () => {
        assert.deepStrictEqual(normalizeFilter(undefined), {});
        assert.deepStrictEqual(normalizeFilter({ refs: [' ', ''], author: '  ', text: ' fix ', paths: ['./src/', 'a/b'] }), { text: 'fix', paths: ['src', 'a/b'] });
        assert.strictEqual(filterKey(normalizeFilter({ text: 'x' })), filterKey(normalizeFilter({ text: ' x ', author: '' })));
        assert.ok(hasGraph({ refs: ['main'], paths: ['src'] }));
        assert.ok(!hasGraph({ author: 'ann' }));
        assert.ok(!hasGraph({ since: 1 }));
    });

    it('builds `git log` with all refs by default, filters, paging and safe revisions', () => {
        const all = logArgs({}, { format: 'F', count: 501 });
        assert.deepStrictEqual(all, ['log', '-z', '--format=F', '--topo-order', '--no-color', '--max-count=501', '--branches', '--remotes', '--tags', 'HEAD', '--']);
        const since = Date.UTC(2024, 0, 2, 3, 4, 5);
        const filtered = logArgs({ refs: ['-x', 'main'], author: 'a.b', text: 'Fix', since, until: since + 1000, paths: ['src'] }, { format: 'F', skip: 500, count: 501 });
        assert.deepStrictEqual(filtered, [
            'log', '-z', '--format=F', '--topo-order', '--no-color', '--parents', '--fixed-strings', '--regexp-ignore-case',
            '--author=a.b', '--grep=Fix', '--since=2024-01-02T03:04:05.000Z', '--until=2024-01-02T03:04:06.000Z',
            '--skip=500', '--max-count=501', '--end-of-options', '-x', 'main', '--', 'src'
        ]);
    });

    it('accepts only hex hashes (≥ 4) for the hash search', () => {
        assert.ok(isHashQuery('abcd'));
        assert.ok(isHashQuery(' ABCDEF1234 '));
        assert.ok(!isHashQuery('abc'));
        assert.ok(!isHashQuery('--all'));
        assert.deepStrictEqual(hashLogArgs('abc12', 'F'), ['log', '-z', '--format=F', '--no-walk', '--max-count=1', '--no-color', 'abc12^{commit}', '--']);
        assert.strictEqual(hashLogArgs('-p', 'F'), undefined);
    });
});
