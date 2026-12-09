import * as assert from 'assert';
import { COMMIT_NOTIFY_AFTER_MS, CommitProgress, commitStepLabel, formatElapsed, shouldNotifyCommitEnd } from './commit-progress.js';

describe('CommitProgress', () => {

    function clock(): { now: () => number; advance: (ms: number) => void } {
        let time = 1000;
        return { now: () => time, advance: ms => { time += ms; } };
    }

    it('times each step from its start and the whole commit until finish', () => {
        const c = clock();
        const progress = new CommitProgress(c.now);
        progress.step('Reformatting code…');
        c.advance(1500);
        assert.deepStrictEqual(progress.snapshot(), { step: 'Reformatting code…', stepElapsedMs: 1500, cancelled: false, finished: false });
        progress.step('Running Git hooks and committing…');
        c.advance(12_000);
        assert.strictEqual(progress.snapshot().stepElapsedMs, 12_000);
        progress.finish('committed');
        c.advance(5000);
        assert.strictEqual(progress.elapsedMs, 13_500);
        assert.strictEqual(progress.outcome, 'committed');
        assert.strictEqual(progress.snapshot().finished, true);
    });

    it('cancel runs the handler of the current step once and stops later steps', () => {
        const progress = new CommitProgress();
        let killed = 0;
        let changes = 0;
        progress.onChange(() => changes++);
        progress.step('Running Git hooks and committing…', () => killed++);
        progress.cancel();
        progress.cancel();
        assert.strictEqual(killed, 1);
        assert.strictEqual(progress.cancelled, true);
        assert.strictEqual(progress.snapshot().step, 'Cancelling…');
        progress.step('Committing in lib…', () => killed++);
        assert.strictEqual(progress.snapshot().step, 'Cancelling…', 'no new step after cancel');
        progress.finish();
        assert.strictEqual(progress.outcome, 'cancelled');
        assert.strictEqual(changes, 3);
    });

    it('the first finish wins; cancel after finish does nothing', () => {
        const progress = new CommitProgress();
        let killed = 0;
        progress.step('Committing…', () => killed++);
        progress.finish('failed');
        progress.finish('committed');
        progress.cancel();
        assert.strictEqual(progress.outcome, 'failed');
        assert.strictEqual(progress.cancelled, false);
        assert.strictEqual(killed, 0);
    });

    it('nothing attempted: finish without an outcome', () => {
        const progress = new CommitProgress();
        progress.finish();
        assert.strictEqual(progress.outcome, undefined);
    });
});

describe('commit progress helpers', () => {

    it('formats elapsed time', () => {
        assert.strictEqual(formatElapsed(0), '0s');
        assert.strictEqual(formatElapsed(999), '0s');
        assert.strictEqual(formatElapsed(12_400), '12s');
        assert.strictEqual(formatElapsed(65_000), '1:05');
        assert.strictEqual(formatElapsed(3_723_000), '1:02:03');
        assert.strictEqual(formatElapsed(-5), '0s');
    });

    it('notifies only about long commits that ended while the window was in the background', () => {
        assert.strictEqual(shouldNotifyCommitEnd('committed', COMMIT_NOTIFY_AFTER_MS, false), true);
        assert.strictEqual(shouldNotifyCommitEnd('failed', 60_000, false), true);
        assert.strictEqual(shouldNotifyCommitEnd('committed', COMMIT_NOTIFY_AFTER_MS - 1, false), false);
        assert.strictEqual(shouldNotifyCommitEnd('committed', 60_000, true), false);
        assert.strictEqual(shouldNotifyCommitEnd('cancelled', 60_000, false), false);
        assert.strictEqual(shouldNotifyCommitEnd(undefined, 60_000, false), false);
    });

    it('names the git commit step after hooks and the repository', () => {
        assert.strictEqual(commitStepLabel(true, undefined), 'Running Git hooks and committing…');
        assert.strictEqual(commitStepLabel(false, undefined), 'Committing…');
        assert.strictEqual(commitStepLabel(true, 'packages/lib'), 'Running Git hooks and committing in packages/lib…');
    });
});
