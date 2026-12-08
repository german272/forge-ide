import * as assert from 'assert';
import { RebaseEditorModel } from './rebase-editor.js';
import type { GitRebasePlanCommit } from './rebase-plan.js';

function commit(name: string, message = `${name} subject\n\n${name} body`): GitRebasePlanCommit {
    return {
        oid: name.repeat(40).substring(0, 40), shortOid: name.repeat(7).substring(0, 7), parents: [], subject: message.split('\n')[0],
        author: 'A', authorEmail: 'a@x', date: 0, refs: [], message
    };
}

describe('RebaseEditorModel', () => {

    const plan = (): GitRebasePlanCommit[] => [commit('a'), commit('b'), commit('c'), commit('d')];

    it('starts with pick for every commit in plan order and is valid', () => {
        const model = new RebaseEditorModel(plan());
        assert.deepStrictEqual(model.entries().map(e => e.action), ['pick', 'pick', 'pick', 'pick']);
        assert.strictEqual(model.validate(), undefined);
        assert.strictEqual(model.changed, false);
    });

    it('moves rows (clamped) and reports the change', () => {
        const model = new RebaseEditorModel(plan());
        assert.strictEqual(model.move(0, 2), 2);
        assert.deepStrictEqual(model.rows.map(r => r.commit.subject[0]), ['b', 'c', 'a', 'd']);
        assert.strictEqual(model.move(3, 10), 3);
        assert.strictEqual(model.move(1, -5), 0);
        assert.deepStrictEqual(model.rows.map(r => r.commit.subject[0]), ['c', 'b', 'a', 'd']);
        assert.ok(model.changed);
        assert.strictEqual(model.validate(), undefined);
    });

    it('edits reword messages; unchanged reword messages are not sent', () => {
        const model = new RebaseEditorModel(plan());
        model.setAction(1, 'reword');
        assert.deepStrictEqual(model.messageTarget(1), { kind: 'reword', text: 'b subject\n\nb body', rows: [1] });
        assert.strictEqual(model.entries()[1].message, undefined);
        model.setMessage(1, 'b new');
        assert.deepStrictEqual(model.entries()[1], { oid: commit('b').oid, action: 'reword', message: 'b new' });
        model.setMessage(1, '');
        assert.match(model.validate() ?? '', /cannot be empty/);
        // Plain picks have a read-only message.
        assert.strictEqual(model.messageTarget(0).kind, 'none');
        model.setMessage(0, 'ignored');
        assert.strictEqual(model.entries()[0].message, undefined);
    });

    it('squash groups: default combined message (fixups and drops excluded), edited message on the first squash', () => {
        const model = new RebaseEditorModel(plan());
        model.setAction(0, 'reword');
        model.setMessage(0, 'a reworded');
        model.setAction(1, 'fixup');
        model.setAction(2, 'drop');
        model.setAction(3, 'squash');
        const target = model.messageTarget(3);
        assert.strictEqual(target.kind, 'squash');
        assert.deepStrictEqual(target.rows, [0, 1, 3]);
        assert.strictEqual(target.text, 'a reworded\n\nd subject\n\nd body');
        assert.deepStrictEqual(model.messageTarget(0), target, 'the head row edits the group message too');
        assert.strictEqual(model.entries()[3].message, undefined, 'not edited: git combines');

        model.setMessage(1, 'all in one');
        const entries = model.entries();
        assert.deepStrictEqual(entries.map(e => [e.action, e.message]), [
            ['reword', 'a reworded'], ['fixup', undefined], ['drop', undefined], ['squash', 'all in one']
        ]);
        assert.strictEqual(model.validate(), undefined);
    });

    it('a fixup-only group has no group message; squash first is invalid', () => {
        const model = new RebaseEditorModel(plan());
        model.setAction(1, 'fixup');
        assert.strictEqual(model.messageTarget(1).kind, 'none');
        model.setAction(0, 'squash');
        assert.match(model.validate() ?? '', /first commit cannot be squashed/);
        model.setAction(0, 'drop');
        assert.strictEqual(model.messageTarget(0).kind, 'none');
        assert.match(model.validate() ?? '', /first commit cannot be fixed up/);
    });
});
