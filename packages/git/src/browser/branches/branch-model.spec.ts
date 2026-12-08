import * as assert from 'assert';
import type { GitBranches, GitBranchState, GitRef, GitRepository, GitStatus } from '../../common/git-protocol.js';
import {
    aheadBehindText, branchActions, branchIndicator, branchLabel, buildPopupRows, combineMessages, defaultPushTarget, errorText,
    fetchFooterText, initialSelection, listFiles, matchesQuery, moveSelection, PopupRow, pullSuccessText, relativeTime,
    resultMessage, rowKey, splitRemoteRef, validateBranchName
} from './branch-model.js';

function branch(extra: Partial<GitBranchState> = {}): GitBranchState {
    return { head: 'main', oid: '0123456789abcdef0123', detached: false, ahead: 0, behind: 0, ...extra };
}

function local(name: string, extra: Partial<GitRef> = {}): GitRef {
    return { name, fullName: `refs/heads/${name}`, type: 'local', oid: 'a'.repeat(40), ...extra };
}

function remote(name: string): GitRef {
    return { name, fullName: `refs/remotes/${name}`, type: 'remote', oid: 'b'.repeat(40) };
}

const REPO: GitRepository = { root: '/work/app', gitDir: '/work/app/.git', kind: 'main', name: 'app' };

function status(state: GitBranchState, extra: Partial<GitStatus> = {}): GitStatus {
    return { repo: REPO.root, branch: state, changes: [], ignored: [], truncated: false, generation: 1, computedAt: 0, ...extra };
}

const BRANCHES: GitBranches = {
    repo: REPO.root,
    current: 'main',
    recent: ['feat/x', 'gone-branch'],
    local: [local('fix/login'), local('main', { current: true, upstream: 'origin/main', ahead: 1, behind: 2 }), local('feat/x', { upstream: 'origin/feat/x', ahead: 3 })],
    remote: [remote('origin/main'), remote('origin'), remote('origin/HEAD'), remote('origin/feat/x'), remote('origin/release/1.4')]
};

function names(rows: readonly PopupRow[]): string[] {
    return rows.map(row => {
        switch (row.kind) {
            case 'action': return `action:${row.id}`;
            case 'header': return `# ${row.label}`;
            case 'branch': return `${row.group}:${row.ref.name}${row.current ? '*' : ''}`;
            default: return `empty:${row.label}`;
        }
    });
}

describe('branch-model', () => {

    describe('branchLabel', () => {
        it('shows the branch, the short oid when detached and the operation in progress', () => {
            assert.strictEqual(branchLabel(branch()), 'main');
            assert.strictEqual(branchLabel(branch({ head: undefined, detached: true })), '01234567');
            assert.strictEqual(branchLabel(branch(), 'rebase'), 'main (rebasing)');
            assert.strictEqual(branchLabel(branch({ head: undefined, detached: true }), 'bisect'), '01234567 (bisecting)');
            assert.strictEqual(branchLabel(branch({ oid: undefined })), 'main', 'unborn branch');
            assert.strictEqual(branchLabel(branch({ head: undefined, oid: undefined })), 'no commits');
        });
    });

    describe('aheadBehindText', () => {
        it('formats only the non-zero counts', () => {
            assert.strictEqual(aheadBehindText(1, 2), '↑1 ↓2');
            assert.strictEqual(aheadBehindText(3, 0), '↑3');
            assert.strictEqual(aheadBehindText(0, 4), '↓4');
            assert.strictEqual(aheadBehindText(0, 0), '');
            assert.strictEqual(aheadBehindText(undefined, undefined), '');
        });
    });

    describe('branchIndicator', () => {
        it('builds the label, counts, tooltip and status bar text', () => {
            const indicator = branchIndicator(REPO, status(branch({ upstream: 'origin/main', ahead: 1, behind: 2 })));
            assert.strictEqual(indicator.label, 'main');
            assert.strictEqual(indicator.ahead, 1);
            assert.strictEqual(indicator.behind, 2);
            assert.strictEqual(indicator.statusText, '$(git-branch) main ↑1 ↓2');
            assert.match(indicator.tooltip, /1 commit to push, 2 commits to pull/);
            assert.match(indicator.tooltip, /Repository: app/);
        });

        it('mentions a missing upstream and a detached HEAD', () => {
            assert.match(branchIndicator(REPO, status(branch())).tooltip, /No upstream branch/);
            const detached = branchIndicator(REPO, status(branch({ head: undefined, detached: true })));
            assert.match(detached.tooltip, /detached HEAD at 01234567/);
            assert.strictEqual(detached.statusText, '$(git-branch) 01234567');
        });

        it('shows a placeholder until the first status', () => {
            assert.strictEqual(branchIndicator(REPO, undefined).label, '…');
        });
    });

    describe('popup rows', () => {
        it('groups Recent / Local / Remote after the actions, current branch first, without origin/HEAD', () => {
            assert.deepStrictEqual(names(buildPopupRows(BRANCHES, '')), [
                'action:new-branch', 'action:checkout-revision',
                '# Recent', 'recent:feat/x',
                '# Local', 'local:main*', 'local:feat/x', 'local:fix/login',
                '# Remote', 'remote:origin/feat/x', 'remote:origin/main', 'remote:origin/release/1.4'
            ]);
        });

        it('filters by every word of the query and hides the actions and Recent', () => {
            assert.deepStrictEqual(names(buildPopupRows(BRANCHES, 'FEAT')), ['# Local', 'local:feat/x', '# Remote', 'remote:origin/feat/x']);
            assert.deepStrictEqual(names(buildPopupRows(BRANCHES, 'origin rel')), ['# Remote', 'remote:origin/release/1.4']);
            assert.deepStrictEqual(names(buildPopupRows(BRANCHES, 'nothing')), ['empty:No matching branches']);
        });

        it('matchesQuery is case-insensitive and needs every word', () => {
            assert.ok(matchesQuery('feature/Login-Page', 'login feat'));
            assert.ok(!matchesQuery('feature/login', 'login fix'));
            assert.ok(matchesQuery('anything', '   '));
        });

        it('moves the selection over selectable rows only, wrapping around', () => {
            const rows = buildPopupRows(BRANCHES, '');
            const first = initialSelection(rows, false);
            assert.strictEqual(first, 0);
            assert.strictEqual(moveSelection(rows, 1, 1), 3, 'skips the Recent header');
            assert.strictEqual(moveSelection(rows, 0, -1), rows.length - 1, 'wraps to the last row');
            assert.strictEqual(moveSelection(rows, rows.length - 1, 1), 0, 'wraps to the first row');
            assert.strictEqual(moveSelection([], 0, 1), -1);
            const filtered = buildPopupRows(BRANCHES, 'feat');
            assert.strictEqual(initialSelection(filtered, true), 1, 'first branch when filtering');
        });

        it('row keys tell Recent and Local rows of a branch apart', () => {
            const rows = buildPopupRows(BRANCHES, '');
            const keys = rows.map(rowKey);
            assert.ok(keys.includes('recent:feat/x'));
            assert.ok(keys.includes('local:feat/x'));
            assert.strictEqual(new Set(keys).size, keys.length);
        });
    });

    describe('branchActions', () => {
        const ids = (ref: GitRef, current: string | undefined) => branchActions(ref, current).map(action => action.id);

        it('offers everything for another local branch', () => {
            assert.deepStrictEqual(ids(local('feat/x'), 'main'),
                ['checkout', 'new-branch-from', 'compare', 'diff-working', 'rebase', 'merge', 'push', 'rename', 'delete']);
            const labels = branchActions(local('feat/x'), 'main').map(action => action.label);
            assert.ok(labels.includes("Rebase 'main' onto 'feat/x'"));
            assert.ok(labels.includes("Merge 'feat/x' into 'main'"));
        });

        it('has no checkout / compare / merge / delete for the current branch', () => {
            assert.deepStrictEqual(ids(local('main'), 'main'), ['new-branch-from', 'diff-working', 'pull', 'push', 'rename']);
        });

        it('pulls a remote branch into the current one and cannot push or rename it', () => {
            assert.deepStrictEqual(ids(remote('origin/feat/x'), 'main'),
                ['checkout', 'new-branch-from', 'compare', 'diff-working', 'rebase', 'merge', 'pull', 'delete']);
            const destructive = branchActions(remote('origin/feat/x'), 'main').find(action => action.id === 'delete');
            assert.strictEqual(destructive?.danger, true);
        });
    });

    describe('fetch footer', () => {
        const now = 10 * 24 * 3600_000;

        it('relativeTime', () => {
            assert.strictEqual(relativeTime(now - 20_000, now), 'just now');
            assert.strictEqual(relativeTime(now - 2 * 60_000, now), '2 min ago');
            assert.strictEqual(relativeTime(now - 3 * 3600_000, now), '3 h ago');
            assert.strictEqual(relativeTime(now - 5 * 24 * 3600_000, now), '5 d ago');
            assert.strictEqual(relativeTime(now + 1000, now), 'just now', 'clock skew');
        });

        it('fetchFooterText', () => {
            assert.strictEqual(fetchFooterText({ repo: 'r', running: false, lastFetchAt: now - 120_000 }, 10, now), 'Fetched 2 min ago · auto every 10 min');
            assert.strictEqual(fetchFooterText({ repo: 'r', running: true }, 10, now), 'Fetching… · auto every 10 min');
            assert.strictEqual(fetchFooterText(undefined, 0, now), 'Not fetched yet · auto fetch off');
        });
    });

    describe('push target', () => {
        it('splitRemoteRef picks the longest matching remote', () => {
            assert.deepStrictEqual(splitRemoteRef('origin/feat/x', ['origin']), { remote: 'origin', branch: 'feat/x' });
            assert.deepStrictEqual(splitRemoteRef('my/fork/main', ['my', 'my/fork']), { remote: 'my/fork', branch: 'main' });
            assert.strictEqual(splitRemoteRef('upstream/main', ['origin']), undefined);
            assert.deepStrictEqual(splitRemoteRef('origin/main', []), { remote: 'origin', branch: 'main' }, 'guess without remotes');
        });

        it('defaultPushTarget uses the upstream, else origin and the same name with --set-upstream', () => {
            assert.deepStrictEqual(defaultPushTarget('main', 'origin/main', ['origin']), { remote: 'origin', remoteBranch: 'main', setUpstream: false });
            assert.deepStrictEqual(defaultPushTarget('feat', 'upstream/feature', ['origin', 'upstream']), { remote: 'upstream', remoteBranch: 'feature', setUpstream: false });
            assert.deepStrictEqual(defaultPushTarget('feat', undefined, ['fork', 'origin']), { remote: 'origin', remoteBranch: 'feat', setUpstream: true });
            assert.deepStrictEqual(defaultPushTarget('feat', undefined, ['fork']), { remote: 'fork', remoteBranch: 'feat', setUpstream: true });
            assert.strictEqual(defaultPushTarget('feat', undefined, []), undefined);
        });

        it('validateBranchName', () => {
            assert.strictEqual(validateBranchName('feat/login-page'), '');
            assert.strictEqual(validateBranchName(''), 'Enter a branch name');
            for (const bad of ['has space', 'a..b', '-dash', 'end/', 'x.lock', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', '@', 'a@{b', 'a//b', '.hidden']) {
                assert.notStrictEqual(validateBranchName(bad), '', bad);
            }
            assert.strictEqual(validateBranchName('main', ['main']), "Branch 'main' already exists");
        });
    });

    describe('results', () => {
        it('reports success, failure, conflicts and cancellation', () => {
            assert.deepStrictEqual(resultMessage('Merge', { ok: true, output: '' }, 'Merged'), { severity: 'info', text: 'Merged' });
            assert.deepStrictEqual(resultMessage('Merge', { ok: false, output: '', cancelled: true }, 'x'), { severity: 'info', text: 'Merge: cancelled' });
            const conflicts = resultMessage('Pull', { ok: false, output: '', conflicts: ['a.ts', 'b.ts'] }, 'x');
            assert.strictEqual(conflicts.severity, 'warning');
            assert.match(conflicts.text, /conflicts in 2 files: a\.ts, b\.ts/);
            const failed = resultMessage('Push', { ok: false, output: '', error: 'Enumerating objects: 5\r\n ! [rejected] main -> main (fetch first)\nerror: failed to push' }, 'x');
            assert.strictEqual(failed.severity, 'error');
            assert.strictEqual(failed.text, 'Push failed: ! [rejected] main -> main (fetch first)\nerror: failed to push');
        });

        it('errorText falls back to the output and caps the length', () => {
            assert.strictEqual(errorText({ ok: false, output: 'fatal: no upstream' }), 'fatal: no upstream');
            assert.strictEqual(errorText({ ok: false, output: '' }), 'unknown error');
            assert.ok(errorText({ ok: false, output: 'x'.repeat(2000) }).length <= 601);
        });

        it('listFiles caps the list', () => {
            const files = Array.from({ length: 12 }, (_, index) => `f${index}`);
            assert.strictEqual(listFiles(files, 10), 'f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 2 more');
            assert.strictEqual(listFiles(['a']), 'a');
        });

        it('pullSuccessText', () => {
            assert.strictEqual(pullSuccessText('Already up to date.\n', 0), 'Already up to date');
            assert.strictEqual(pullSuccessText('Current branch main is up to date.', 0), 'Already up to date');
            assert.strictEqual(pullSuccessText('Fast-forward\n a.ts | 2 +-', 2), '2 commits pulled');
            assert.strictEqual(pullSuccessText('Fast-forward', 1), '1 commit pulled');
            assert.strictEqual(pullSuccessText('Fast-forward', undefined), 'Updated');
        });

        it('combineMessages keeps a single message and prefixes several with the repository', () => {
            const ok = { severity: 'info' as const, text: 'Already up to date' };
            const bad = { severity: 'error' as const, text: 'Update failed: boom' };
            assert.deepStrictEqual(combineMessages([{ repo: 'app', message: ok }]), ok);
            assert.deepStrictEqual(combineMessages([{ repo: 'app', message: ok }, { repo: 'lib', message: bad }]),
                { severity: 'error', text: 'app: Already up to date\nlib: Update failed: boom' });
        });
    });
});
