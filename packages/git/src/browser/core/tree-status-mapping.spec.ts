import * as assert from 'assert';
import type { GitChange, GitChangeKind, GitStatus } from '../../common/git-protocol.js';
import { deepestRoot, fallbackProjectId, isEqualOrInside, joinPath, relativeTo, trimSlash } from './git-paths.js';
import { projectTreeEntries, treeStatusOf } from './tree-status-mapping.js';

function change(path: string, kind: GitChangeKind): GitChange {
    return { path, kind, xy: kind === 'untracked' ? '??' : '.M', staged: false, unstaged: true };
}

function status(repo: string, changes: GitChange[], ignored: string[] = []): GitStatus {
    return {
        repo,
        branch: { head: 'main', oid: 'abc', detached: false, ahead: 0, behind: 0 },
        changes,
        ignored,
        truncated: false,
        generation: 1,
        computedAt: 0
    };
}

describe('git paths', () => {

    it('relates paths to roots', () => {
        assert.strictEqual(trimSlash('/a/b/'), '/a/b');
        assert.strictEqual(trimSlash('/'), '/');
        assert.ok(isEqualOrInside('/a/b/c', '/a/b'));
        assert.ok(isEqualOrInside('/a/b', '/a/b/'));
        assert.ok(!isEqualOrInside('/a/bc', '/a/b'));
        assert.strictEqual(relativeTo('/a/b', '/a/b/c/d.ts'), 'c/d.ts');
        assert.strictEqual(relativeTo('/a/b', '/a/b'), '');
        assert.strictEqual(relativeTo('/a/b', '/a/bc/d.ts'), undefined);
        assert.strictEqual(joinPath('/a/b/', 'c.ts'), '/a/b/c.ts');
        assert.strictEqual(joinPath('/a/b', ''), '/a/b');
    });

    it('picks the deepest repository', () => {
        const repos = [{ root: '/p' }, { root: '/p/nested' }, { root: '/other' }];
        assert.strictEqual(deepestRoot(repos, '/p/nested/x.ts')?.root, '/p/nested');
        assert.strictEqual(deepestRoot(repos, '/p/x.ts')?.root, '/p');
        assert.strictEqual(deepestRoot(repos, '/q/x.ts'), undefined);
    });

    it('derives a stable fallback project id', () => {
        assert.strictEqual(fallbackProjectId('/p/'), fallbackProjectId('/p'));
        assert.notStrictEqual(fallbackProjectId('/p'), fallbackProjectId('/q'));
        assert.match(fallbackProjectId('/p'), /^root-[0-9a-f]{8}$/);
    });
});

describe('tree status mapping', () => {

    it('maps change kinds to tree colours', () => {
        assert.strictEqual(treeStatusOf('modified'), 'modified');
        assert.strictEqual(treeStatusOf('typechange'), 'modified');
        assert.strictEqual(treeStatusOf('copied'), 'renamed');
        assert.strictEqual(treeStatusOf('untracked'), 'untracked');
        assert.strictEqual(treeStatusOf('conflict'), 'conflict');
    });

    it('keeps paths of a repository at the project root and turns ignored folders into folder entries', () => {
        const entries = projectTreeEntries('/p', [{
            root: '/p',
            status: status('/p', [change('src/a.ts', 'modified'), change('new.ts', 'untracked')], ['node_modules/', 'debug.log'])
        }]);
        assert.deepStrictEqual(entries, [
            { path: 'src/a.ts', status: 'modified' },
            { path: 'new.ts', status: 'untracked' },
            { path: 'node_modules', status: 'ignored', isDir: true },
            { path: 'debug.log', status: 'ignored' }
        ]);
    });

    it('strips the prefix when the project is a sub-folder of the repository', () => {
        const entries = projectTreeEntries('/repo/packages/app', [{
            root: '/repo',
            status: status('/repo', [change('packages/app/src/a.ts', 'modified'), change('packages/other/b.ts', 'modified')], ['packages/'])
        }]);
        assert.deepStrictEqual(entries, [
            { path: 'src/a.ts', status: 'modified' },
            { path: '', status: 'ignored', isDir: true }
        ]);
    });

    it('prepends nested repository roots and drops the parent\'s entries for them', () => {
        const entries = projectTreeEntries('/p', [
            { root: '/p', status: status('/p', [change('lib/', 'untracked'), change('lib/x.ts', 'untracked'), change('a.ts', 'added')]) },
            { root: '/p/lib', status: status('/p/lib', [change('x.ts', 'modified')]) }
        ]);
        assert.deepStrictEqual(entries, [
            { path: 'a.ts', status: 'added' },
            { path: 'lib/x.ts', status: 'modified' }
        ]);
    });

    it('skips repositories without status or outside the project', () => {
        assert.deepStrictEqual(projectTreeEntries('/p', [
            { root: '/p', status: undefined },
            { root: '/q', status: status('/q', [change('a.ts', 'modified')]) }
        ]), []);
    });
});
