import * as assert from 'assert';
import type { GitChange, GitChangeKind } from '../../common/git-protocol.js';
import { treeRollbackPlan } from './tree-rollback.js';

function change(path: string, kind: GitChangeKind, origPath?: string): GitChange {
    return { path, kind, xy: kind === 'untracked' ? '??' : '.M', staged: false, unstaged: true, ...(origPath ? { origPath } : {}) };
}

describe('treeRollbackPlan', () => {

    const repo = {
        root: '/p',
        changes: [
            change('src/a.ts', 'modified'),
            change('src/new.ts', 'added'),
            change('src/scratch.ts', 'untracked'),
            change('src/deep/b.ts', 'deleted'),
            change('lib/moved.ts', 'renamed', 'src/old.ts'),
            change('README.md', 'modified')
        ]
    };

    it('a single changed file', () => {
        assert.deepStrictEqual(treeRollbackPlan(['/p/src/a.ts'], [repo]), {
            groups: [{ repo: '/p', paths: ['src/a.ts'] }], files: ['/p/src/a.ts'], addedCount: 0
        });
    });

    it('a folder covers its changed files, never unversioned ones; renames bring their old path', () => {
        const plan = treeRollbackPlan(['/p/src'], [repo]);
        assert.deepStrictEqual(plan.groups, [{ repo: '/p', paths: ['src/a.ts', 'src/new.ts', 'src/deep/b.ts', 'lib/moved.ts', 'src/old.ts'] }]);
        assert.deepStrictEqual(plan.files, ['/p/src/a.ts', '/p/src/new.ts', '/p/src/deep/b.ts', '/p/lib/moved.ts']);
        assert.strictEqual(plan.addedCount, 1);
    });

    it('unchanged or unversioned selection: nothing to roll back', () => {
        assert.deepStrictEqual(treeRollbackPlan(['/p/src/scratch.ts', '/p/other.ts'], [repo]).files, []);
        assert.deepStrictEqual(treeRollbackPlan(['/elsewhere'], [repo]).groups, []);
    });

    it('several selected files, the root and nested repositories', () => {
        const inner = { root: '/p/packages/inner', changes: [change('x.ts', 'modified')] };
        const outer = { root: '/p', changes: [change('a.ts', 'modified')] };
        assert.deepStrictEqual(treeRollbackPlan(['/p'], [outer, inner]).groups, [
            { repo: '/p/packages/inner', paths: ['x.ts'] },
            { repo: '/p', paths: ['a.ts'] }
        ]);
        assert.deepStrictEqual(treeRollbackPlan(['/p/a.ts', '/p/packages/inner/x.ts', '/p/a.ts'], [outer, inner]).files,
            ['/p/packages/inner/x.ts', '/p/a.ts']);
    });
});
