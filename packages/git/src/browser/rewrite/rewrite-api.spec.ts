import * as assert from 'assert';
import { canSkip, isCommitActionArgs, isRewriteOperation, operationStatusText, parseRebaseProgress } from './rewrite-api.js';

describe('rewrite frontend helpers', () => {

    it('parses rebase progress from the git dir files', () => {
        assert.deepStrictEqual(parseRebaseProgress('refs/heads/main\n', '2\n', '5\n'), { branch: 'main', step: 2, total: 5 });
        assert.deepStrictEqual(parseRebaseProgress('refs/heads/feature/x', undefined, '3'), { branch: 'feature/x' });
        assert.deepStrictEqual(parseRebaseProgress('detached HEAD', '7', '3'), { step: 3, total: 3 });
        assert.deepStrictEqual(parseRebaseProgress(undefined, 'x', '0'), {});
    });

    it('builds the status bar text', () => {
        assert.strictEqual(operationStatusText('rebase', undefined, { branch: 'main', step: 2, total: 5 }), 'Rebasing main (2/5)');
        assert.strictEqual(operationStatusText('rebase', 'other', {}), 'Rebasing other');
        assert.strictEqual(operationStatusText('rebase', undefined, undefined), 'Rebasing');
        assert.strictEqual(operationStatusText('merge', 'main', undefined), 'Merging into main');
        assert.strictEqual(operationStatusText('cherry-pick', 'main', undefined), 'Cherry-picking');
        assert.strictEqual(operationStatusText('revert', undefined, undefined), 'Reverting');
    });

    it('knows which operations continue / skip apply to', () => {
        assert.ok(isRewriteOperation('merge') && isRewriteOperation('revert'));
        assert.ok(!isRewriteOperation('bisect') && !isRewriteOperation(undefined));
        assert.ok(canSkip('rebase') && canSkip('cherry-pick') && !canSkip('merge'));
    });

    it('recognizes commit action args', () => {
        assert.ok(isCommitActionArgs({ repo: '/r', oids: ['abc'] }));
        assert.ok(!isCommitActionArgs({ repo: '/r', oids: [] }));
        assert.ok(!isCommitActionArgs({ repo: '/r' }));
        assert.ok(!isCommitActionArgs('/r'));
        assert.ok(!isCommitActionArgs(undefined));
    });
});
