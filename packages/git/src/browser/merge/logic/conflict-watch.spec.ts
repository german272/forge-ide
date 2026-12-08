import * as assert from 'assert';
import type { GitChange, GitStatus } from '../../../common/git-protocol.js';
import { ConflictEpisodes, conflictCount, conflictsMessage } from './conflict-watch.js';

function status(...kinds: GitChange['kind'][]): GitStatus {
    return {
        repo: '/r',
        branch: { head: 'main', oid: 'abc', detached: false, ahead: 0, behind: 0 },
        changes: kinds.map((kind, i) => ({ path: `f${i}`, kind, xy: 'UU', staged: false, unstaged: true })),
        ignored: [],
        truncated: false,
        generation: 1,
        computedAt: 0
    };
}

describe('conflict watch', () => {

    it('counts conflicted files', () => {
        assert.strictEqual(conflictCount(status('modified', 'conflict', 'conflict', 'untracked')), 2);
        assert.strictEqual(conflictCount(undefined), 0);
    });

    it('opens the dialog once per episode, notifies about conflicts found at startup', () => {
        const episodes = new ConflictEpisodes();
        assert.strictEqual(episodes.update('/a', 0), undefined);
        assert.strictEqual(episodes.update('/a', 2), 'open-dialog');
        assert.strictEqual(episodes.update('/a', 1), undefined, 'same episode');
        assert.strictEqual(episodes.update('/a', 3), undefined, 'still the same episode');
        assert.strictEqual(episodes.update('/a', 0), undefined);
        assert.strictEqual(episodes.update('/a', 1), 'open-dialog', 'a new episode (next rebase step)');
        assert.strictEqual(episodes.update('/b', 4), 'notify', 'already conflicted when first seen');
        assert.strictEqual(episodes.update('/b', 4), undefined);
        episodes.forget('/b');
        assert.ok(!episodes.has('/b'));
        episodes.retainOnly(new Set(['/x']));
        assert.ok(!episodes.has('/a'));
    });

    it('formats the notification', () => {
        assert.strictEqual(conflictsMessage(1), '1 file has conflicts');
        assert.strictEqual(conflictsMessage(3), '3 files have conflicts');
    });
});
