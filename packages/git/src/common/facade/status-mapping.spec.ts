import * as assert from 'assert';
import type { GitChange, GitChangeKind } from '../git-protocol.js';
import { Status } from './git-api.js';
import { groupChanges, isRenameStatus, mapChange, statusOfDiffLetter } from './status-mapping.js';

function change(path: string, xy: string, kind: GitChangeKind, origPath?: string): GitChange {
    return {
        path, xy, kind, staged: xy.charAt(0) !== '.' && xy.charAt(0) !== '?', unstaged: xy.charAt(1) !== '.',
        ...(origPath !== undefined ? { origPath } : {})
    };
}

function mapped(c: GitChange): string[] {
    return mapChange(c).map(m => `${m.group}:${m.status}`);
}

describe('facade status mapping', () => {

    it('maps staged and unstaged letters to the index and working tree groups', () => {
        assert.deepStrictEqual(mapped(change('a', 'M.', 'modified')), [`index:${Status.INDEX_MODIFIED}`]);
        assert.deepStrictEqual(mapped(change('a', '.M', 'modified')), [`workingTree:${Status.MODIFIED}`]);
        assert.deepStrictEqual(mapped(change('a', 'MM', 'modified')), [`index:${Status.INDEX_MODIFIED}`, `workingTree:${Status.MODIFIED}`]);
        assert.deepStrictEqual(mapped(change('a', 'A.', 'added')), [`index:${Status.INDEX_ADDED}`]);
        assert.deepStrictEqual(mapped(change('a', 'AM', 'added')), [`index:${Status.INDEX_ADDED}`, `workingTree:${Status.MODIFIED}`]);
        assert.deepStrictEqual(mapped(change('a', 'D.', 'deleted')), [`index:${Status.INDEX_DELETED}`]);
        assert.deepStrictEqual(mapped(change('a', '.D', 'deleted')), [`workingTree:${Status.DELETED}`]);
        assert.deepStrictEqual(mapped(change('a', '.A', 'added')), [`workingTree:${Status.INTENT_TO_ADD}`]);
        assert.deepStrictEqual(mapped(change('a', '.T', 'typechange')), [`workingTree:${Status.TYPE_CHANGED}`]);
        assert.deepStrictEqual(mapped(change('a', 'T.', 'typechange')), [`index:${Status.INDEX_MODIFIED}`]);
        assert.deepStrictEqual(mapped(change('a', 'C.', 'copied', 'b')), [`index:${Status.INDEX_COPIED}`]);
    });

    it('keeps both paths of renames', () => {
        const [index, workingTree] = mapChange(change('new.ts', 'RM', 'renamed', 'old.ts'));
        assert.deepStrictEqual(index, { group: 'index', status: Status.INDEX_RENAMED, path: 'new.ts', origPath: 'old.ts' });
        assert.deepStrictEqual(workingTree, { group: 'workingTree', status: Status.MODIFIED, path: 'new.ts', origPath: 'old.ts' });
        assert.deepStrictEqual(mapped(change('n', '.R', 'renamed', 'o')), [`workingTree:${Status.INTENT_TO_RENAME}`]);
    });

    it('puts untracked files in the working tree group and conflicts in the merge group', () => {
        assert.deepStrictEqual(mapped(change('u', '??', 'untracked')), [`workingTree:${Status.UNTRACKED}`]);
        const conflicts: [string, Status][] = [
            ['UU', Status.BOTH_MODIFIED], ['AA', Status.BOTH_ADDED], ['DD', Status.BOTH_DELETED], ['AU', Status.ADDED_BY_US],
            ['UA', Status.ADDED_BY_THEM], ['DU', Status.DELETED_BY_US], ['UD', Status.DELETED_BY_THEM]
        ];
        for (const [xy, status] of conflicts) {
            assert.deepStrictEqual(mapped(change('c', xy, 'conflict')), [`merge:${status}`], xy);
        }
    });

    it('matches the numeric values of VS Code\'s Status enum', () => {
        assert.strictEqual(Status.INDEX_MODIFIED, 0);
        assert.strictEqual(Status.MODIFIED, 5);
        assert.strictEqual(Status.UNTRACKED, 7);
        assert.strictEqual(Status.TYPE_CHANGED, 11);
        assert.strictEqual(Status.BOTH_MODIFIED, 18);
    });

    it('groups a status and maps diff letters', () => {
        const groups = groupChanges([change('a', 'MM', 'modified'), change('b', '??', 'untracked'), change('c', 'UU', 'conflict')]);
        assert.deepStrictEqual(groups.index.map(c => c.path), ['a']);
        assert.deepStrictEqual(groups.workingTree.map(c => c.path), ['a', 'b']);
        assert.deepStrictEqual(groups.merge.map(c => c.path), ['c']);
        assert.strictEqual(statusOfDiffLetter('R100'), Status.INDEX_RENAMED);
        assert.strictEqual(statusOfDiffLetter('A'), Status.INDEX_ADDED);
        assert.strictEqual(statusOfDiffLetter('X'), undefined);
        assert.ok(isRenameStatus(Status.INDEX_RENAMED));
        assert.ok(!isRenameStatus(Status.MODIFIED));
    });
});
