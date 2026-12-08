import * as assert from 'assert';
import {
    MESSAGE_HISTORY_LIMIT, activeChangelist, changelistOf, createChangelist, createChangelistsData, deleteChangelist, moveFiles,
    partitionFiles, pruneFiles, pushMessageHistory, renameChangelist, setActiveChangelist, validateChangelists
} from './changelists.js';

describe('changelists model', () => {

    it('starts with the default active list', () => {
        const data = createChangelistsData();
        assert.strictEqual(activeChangelist(data).name, 'Changes');
        assert.strictEqual(changelistOf(data, '/p/a.ts'), 'default');
    });

    it('creates, moves files, partitions, and keeps data immutable', () => {
        const initial = createChangelistsData();
        const { data: withList, id } = createChangelist(initial, 'Feature', { comment: 'wip' });
        assert.notStrictEqual(withList, initial);
        assert.strictEqual(initial.lists.length, 1);
        assert.strictEqual(createChangelist(withList, 'feature').id, id, 'names are unique, case-insensitive');
        const moved = moveFiles(withList, ['/p/a.ts', '/p/b.ts'], id);
        assert.strictEqual(changelistOf(moved, '/p/a.ts'), id);
        const back = moveFiles(moved, ['/p/a.ts'], 'default');
        assert.deepStrictEqual(back.lists.map(l => l.files), [['/p/a.ts'], ['/p/b.ts']]);
        const parts = partitionFiles(back, ['/p/a.ts', '/p/b.ts', '/p/c.ts']);
        assert.deepStrictEqual([...parts.entries()], [['default', ['/p/a.ts', '/p/c.ts']], [id, ['/p/b.ts']]]);
        assert.strictEqual(moveFiles(back, ['/x'], 'missing'), back);
    });

    it('renames, activates and deletes', () => {
        const { data, id } = createChangelist(createChangelistsData(), 'Feature', { setActive: true });
        assert.strictEqual(data.activeId, id);
        const renamed = renameChangelist(data, id, 'Feature 2', 'comment');
        assert.strictEqual(renamed.lists[1].name, 'Feature 2');
        assert.strictEqual(renamed.lists[1].comment, 'comment');
        assert.strictEqual(renameChangelist(renamed, id, 'changes'), renamed, 'duplicate name refused');
        const withFile = moveFiles(renamed, ['/p/a.ts'], id);
        const deleted = deleteChangelist(withFile, id);
        assert.strictEqual(deleted.activeId, 'default');
        assert.strictEqual(changelistOf(deleted, '/p/a.ts'), 'default');
        assert.strictEqual(deleteChangelist(deleted, 'default'), deleted, 'the last list stays');
        assert.strictEqual(setActiveChangelist(deleted, 'nope'), deleted);
    });

    it('keeps a bounded, deduplicated message history', () => {
        let data = createChangelistsData();
        for (let i = 0; i < 25; i++) {
            data = pushMessageHistory(data, `message ${i}`);
        }
        data = pushMessageHistory(data, 'message 20');
        data = pushMessageHistory(data, '   ');
        assert.strictEqual(data.messageHistory.length, MESSAGE_HISTORY_LIMIT);
        assert.strictEqual(data.messageHistory[0], 'message 20');
        assert.strictEqual(data.messageHistory.filter(m => m === 'message 20').length, 1);
    });

    it('prunes files and validates stored data', () => {
        const data = moveFiles(createChangelistsData(), ['/a', '/b'], 'default');
        assert.deepStrictEqual(pruneFiles(data, f => f === '/a').lists[0].files, ['/a']);
        assert.strictEqual(pruneFiles(data, () => true), data);
        assert.strictEqual(validateChangelists({ version: 2 }), undefined);
        assert.strictEqual(validateChangelists('x'), undefined);
        assert.strictEqual(validateChangelists({ version: 1, lists: [{ id: 1 }], activeId: 'a', messageHistory: [] }), undefined);
        const repaired = validateChangelists({
            version: 1,
            lists: [{ id: 'a', name: 'A', files: ['/x', '/x'] }, { id: 'b', name: 'B', files: ['/x', '/y'] }],
            activeId: 'missing',
            messageHistory: 'oops'
        })!;
        assert.deepStrictEqual(repaired.lists.map(l => l.files), [['/x'], ['/y']]);
        assert.strictEqual(repaired.activeId, 'a');
        assert.deepStrictEqual(repaired.messageHistory, []);
    });
});
