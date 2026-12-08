import * as assert from 'assert';
import { RefType, Status } from './git-api.js';
import {
    FACADE_LOG_FORMAT, isBinary, logArgs, parseConfigList, parseLog, parseLsFilesStage, parseLsTree, parseNameStatus, parseRefs,
    refQueryArgs, splitRemoteRef
} from './facade-parsers.js';

describe('facade parsers', () => {

    it('splits remote refs by the longest known remote', () => {
        assert.deepStrictEqual(splitRemoteRef('origin/feature/x', ['origin']), { remote: 'origin', name: 'feature/x' });
        assert.deepStrictEqual(splitRemoteRef('team/a/main', ['team', 'team/a']), { remote: 'team/a', name: 'main' });
        assert.deepStrictEqual(splitRemoteRef('up/main', []), { remote: 'up', name: 'main' });
        assert.deepStrictEqual(splitRemoteRef('lonely', []), { remote: 'lonely', name: '' });
    });

    it('parses refs: branches with upstreams, remotes, peeled tags, skipping symbolic refs', () => {
        const output = [
            ['refs/heads/main', 'aaa', '', 'origin/main', 'ahead 1, behind 2', ''].join('\0'),
            ['refs/heads/old', 'bbb', '', 'origin/old', 'gone', ''].join('\0'),
            ['refs/heads/topic', 'ccc', '', '', '', ''].join('\0'),
            ['refs/remotes/origin/HEAD', 'aaa', '', '', '', 'refs/remotes/origin/main'].join('\0'),
            ['refs/remotes/origin/main', 'aaa', '', '', '', ''].join('\0'),
            ['refs/tags/v1', 'tagobj', 'ddd', '', '', ''].join('\0'),
            ['refs/tags/light', 'eee', '', '', '', ''].join('\0'),
            ['refs/stash', 'fff', '', '', '', ''].join('\0'),
            ''
        ].join('\n');
        const refs = parseRefs(output, ['origin']);
        assert.deepStrictEqual(refs, [
            { type: RefType.Head, name: 'main', commit: 'aaa', upstream: { remote: 'origin', name: 'main' }, ahead: 1, behind: 2 },
            { type: RefType.Head, name: 'old', commit: 'bbb', upstream: { remote: 'origin', name: 'old' }, ahead: undefined, behind: undefined },
            { type: RefType.Head, name: 'topic', commit: 'ccc' },
            { type: RefType.RemoteHead, name: 'origin/main', commit: 'aaa', remote: 'origin' },
            { type: RefType.Tag, name: 'v1', commit: 'ddd' },
            { type: RefType.Tag, name: 'light', commit: 'eee' }
        ]);
    });

    it('builds for-each-ref arguments from a ref query', () => {
        const args = refQueryArgs({ count: 5, sort: 'committerdate', contains: 'abc', pattern: 'heads' }, ['refs/heads']);
        assert.deepStrictEqual(args.slice(2), ['--count=5', '--sort=-committerdate', '--contains', 'abc', 'refs/heads']);
        assert.deepStrictEqual(refQueryArgs({}, ['refs/heads', 'refs/tags']).slice(2), ['refs/heads', 'refs/tags']);
    });

    it('parses log records with parents, refs, multi-line messages and short stats', () => {
        const record = (fields: string[], rest: string) => `\x1e${fields.join('\x1f')}\x1f${rest}`;
        const output = record(['1111aaaa', 'Ann', 'ann@x', '1700000000', '1700000100', '2222bbbb 3333cccc', 'HEAD -> main, origin/main', 'Merge it\n\nBody line\n'],
            '\n\n 2 files changed, 3 insertions(+), 1 deletion(-)\n')
            + record(['2222bbbb', 'Bob', 'bob@x', '1600000000', '1600000000', '', '', 'root\n'], '\n');
        const commits = parseLog(output);
        assert.strictEqual(commits.length, 2);
        assert.deepStrictEqual(commits[0], {
            hash: '1111aaaa', message: 'Merge it\n\nBody line', parents: ['2222bbbb', '3333cccc'],
            authorDate: new Date(1_700_000_000_000), authorName: 'Ann', authorEmail: 'ann@x', commitDate: new Date(1_700_000_100_000),
            refNames: ['HEAD -> main', 'origin/main'], shortStat: { files: 2, insertions: 3, deletions: 1 }
        });
        assert.deepStrictEqual(commits[1]!.parents, []);
        assert.strictEqual(commits[1]!.shortStat, undefined);
        assert.deepStrictEqual(parseLog(''), []);
    });

    it('builds log arguments like VS Code\'s LogOptions', () => {
        assert.deepStrictEqual(logArgs(), ['log', `--format=${FACADE_LOG_FORMAT}`, '-n32', '--']);
        assert.deepStrictEqual(logArgs({ maxEntries: 5, path: 'a.ts', reverse: true, shortStats: true, author: 'Ann', grep: 'fix', skip: 2, maxParents: 1, range: 'a..b' }),
            ['log', `--format=${FACADE_LOG_FORMAT}`, '-n5', '--reverse', '--shortstat', '--author=Ann', '--grep=fix', '--max-parents=1', '--skip=2', 'a..b', '--', 'a.ts']);
        assert.deepStrictEqual(logArgs({ refNames: ['main', 'dev'], sortByAuthorDate: true }).slice(3), ['--author-date-order', 'main', 'dev', '--']);
    });

    it('parses name-status diffs', () => {
        const output = ['M', 'a.ts', 'R087', 'old.ts', 'new.ts', 'A', 'b.ts', 'D', 'c.ts', 'X', 'weird', 'C100', 'src.ts', 'copy.ts', ''].join('\0');
        assert.deepStrictEqual(parseNameStatus(output), [
            { status: Status.MODIFIED, path: 'a.ts' },
            { status: Status.INDEX_RENAMED, path: 'new.ts', origPath: 'old.ts' },
            { status: Status.INDEX_ADDED, path: 'b.ts' },
            { status: Status.DELETED, path: 'c.ts' },
            { status: Status.INDEX_COPIED, path: 'copy.ts', origPath: 'src.ts' }
        ]);
    });

    it('parses config lists and object listings', () => {
        assert.deepStrictEqual(parseConfigList('user.name\nAnn\0core.bare\nfalse\0flag\0multi.line\na\nb\0'), [
            { key: 'user.name', value: 'Ann' }, { key: 'core.bare', value: 'false' }, { key: 'flag', value: '' }, { key: 'multi.line', value: 'a\nb' }
        ]);
        assert.deepStrictEqual(parseLsTree('100644 blob 0123abcd     42\ta.ts\n'), { mode: '100644', object: '0123abcd', size: 42 });
        assert.deepStrictEqual(parseLsTree('160000 commit 0123abcd       -\tsub\n'), { mode: '160000', object: '0123abcd', size: 0 });
        assert.strictEqual(parseLsTree(''), undefined);
        assert.deepStrictEqual(parseLsFilesStage('100644 89abcdef 0\ta.ts\n'), { mode: '100644', object: '89abcdef' });
        assert.strictEqual(parseLsFilesStage(''), undefined);
        assert.ok(isBinary(new Uint8Array([65, 0, 66])));
        assert.ok(!isBinary(new TextEncoder().encode('plain text')));
    });
});
