import * as assert from 'assert';
import type { GitChange, GitStatus } from '../../common/git-protocol.js';
import { commitFiles, isWriteRequest, pushRequest, splitCleanPaths, toRepositoryDto } from './facade-model.js';

function change(path: string, xy: string, kind: GitChange['kind'], origPath?: string): GitChange {
    return {
        path, xy, kind, staged: xy.charAt(0) !== '.' && xy.charAt(0) !== '?', unstaged: xy.charAt(1) !== '.',
        ...(origPath !== undefined ? { origPath } : {})
    };
}

function status(branch: Partial<GitStatus['branch']>, changes: GitChange[] = []): GitStatus {
    return {
        repo: '/r', branch: { head: 'main', oid: 'abc', detached: false, ahead: 0, behind: 0, ...branch }, changes, ignored: [],
        truncated: false, generation: 7, computedAt: 0
    };
}

const remotes = [{ name: 'origin', fetchUrl: 'u', pushUrl: 'u' }, { name: 'fork', fetchUrl: 'f', pushUrl: 'f' }];

describe('git facade frontend model', () => {

    it('builds repository DTOs from the status model', () => {
        const repository = { root: '/r', gitDir: '/r/.git', kind: 'main' as const, name: 'r' };
        const merging = { ...status({}, [change('a', 'UU', 'conflict')]), operation: 'merge' as const };
        assert.deepStrictEqual(toRepositoryDto(repository, merging, remotes, 3), {
            root: '/r', kind: 'main', branch: merging.branch, changes: merging.changes, remotes, refsVersion: 3, generation: 7, operation: 'merge'
        });
        assert.deepStrictEqual(toRepositoryDto(repository, undefined, [], 0), {
            root: '/r', kind: 'main', branch: undefined, changes: [], remotes: [], refsVersion: 0, generation: 0
        });
    });

    it('commits the staged files, or every tracked change with `all`', () => {
        const changes = [change('a', 'M.', 'modified'), change('b', '.M', 'modified'), change('n', 'R.', 'renamed', 'o'),
            change('u', '??', 'untracked'), change('c', 'UU', 'conflict')];
        assert.deepStrictEqual(commitFiles(changes, undefined), [{ path: 'a' }, { path: 'n', origPath: 'o' }]);
        assert.deepStrictEqual(commitFiles(changes, true), [{ path: 'a' }, { path: 'b' }, { path: 'n', origPath: 'o' }]);
        assert.deepStrictEqual(commitFiles(changes, 'tracked'), commitFiles(changes, true));
    });

    it('splits clean paths into untracked and tracked', () => {
        assert.deepStrictEqual(splitCleanPaths(['a', 'u', 'x'], [change('a', '.M', 'modified'), change('u', '??', 'untracked')]),
            { untracked: ['u'], tracked: ['a', 'x'] });
    });

    it('resolves push defaults like VS Code', () => {
        const tracked = status({ upstream: 'origin/main-remote' });
        assert.deepStrictEqual(pushRequest({ op: 'push', repo: '/r' }, tracked, remotes),
            { repo: '/r', branch: 'main', remote: 'origin', remoteBranch: 'main-remote', force: 'none', setUpstream: false });
        assert.deepStrictEqual(pushRequest({ op: 'push', repo: '/r', remote: 'fork', force: true }, tracked, remotes),
            { repo: '/r', branch: 'main', remote: 'fork', remoteBranch: 'main', force: 'with-lease', setUpstream: false });
        assert.deepStrictEqual(pushRequest({ op: 'push', repo: '/r' }, status({}), remotes),
            { repo: '/r', branch: 'main', remote: 'origin', remoteBranch: 'main', force: 'none', setUpstream: true });
        assert.deepStrictEqual(pushRequest({ op: 'push', repo: '/r', branch: 'topic:review', setUpstream: false }, tracked, [remotes[1]!]),
            { repo: '/r', branch: 'topic', remote: 'fork', remoteBranch: 'review', force: 'none', setUpstream: false });
        assert.strictEqual(pushRequest({ op: 'push', repo: '/r' }, status({ head: undefined, detached: true }), remotes), 'HEAD is detached: nothing to push');
        assert.strictEqual(pushRequest({ op: 'push', repo: '/r' }, status({}), []), 'No remote to push to');
    });

    it('accepts only known write requests', () => {
        assert.ok(isWriteRequest({ op: 'commit', repo: '/r', message: 'm' }));
        assert.ok(!isWriteRequest({ op: 'format-disk', repo: '/r' }));
        assert.ok(!isWriteRequest({ op: 'fetch' }));
        assert.ok(!isWriteRequest(null));
        assert.ok(!isWriteRequest('fetch'));
    });
});
