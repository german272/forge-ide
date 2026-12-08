import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { GitRebaseEntry, GitRebasePlan } from '../../../common/git-advanced-protocol.js';
import { GitService } from '../git-service.js';
import { cleanupTemps, commitAll, git, initRepo, readFile, setupGitTestEnv, tempDir, writeFile } from '../test-git-env.js';
import { REBASE_MESSAGES_FOLDER } from './rewrite-ops.js';

describe('GitRewriteOps (integration with real git)', function (): void {
    this.timeout(30_000);

    let service: GitService;

    before(() => setupGitTestEnv());
    beforeEach(() => {
        service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    const head = (root: string): string => git(root, 'rev-parse', 'HEAD').trim();
    const subjects = (root: string, count: number): string[] => git(root, 'log', `-${count}`, '--format=%s').trim().split('\n');
    const operation = async (root: string): Promise<string | undefined> => (await service.getStatus(root))?.operation;

    /** main: init → c1 (one.txt) → c2 (two.txt) → c3 (three.txt), each with its own file. */
    async function linearRepo(): Promise<{ root: string; oids: string[] }> {
        const root = initRepo();
        writeFile(root, 'base.txt', 'base\n');
        commitAll(root, 'init');
        const oids = [head(root)];
        for (const [file, message] of [['one.txt', 'c1'], ['two.txt', 'c2'], ['three.txt', 'c3']]) {
            writeFile(root, file, `${message}\n`);
            commitAll(root, message);
            oids.push(head(root));
        }
        await service.openProject(root);
        return { root, oids };
    }

    describe('cherry-pick and revert', () => {

        it('cherry-picks several commits oldest first (given newest first)', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            git(root, 'checkout', '-q', '-b', 'feature');
            writeFile(root, 'f1.txt', '1\n');
            commitAll(root, 'f1');
            const f1 = head(root);
            writeFile(root, 'f1.txt', '1\n2\n');
            commitAll(root, 'f2');
            const f2 = head(root);
            git(root, 'checkout', '-q', 'main');
            await service.openProject(root);

            const result = await service.cherryPick(root, [f2, f1]);
            assert.ok(result.ok, result.error);
            assert.strictEqual(result.stopped, undefined);
            assert.deepStrictEqual(subjects(root, 3), ['f2', 'f1', 'init']);
            assert.strictEqual(readFile(root, 'f1.txt'), '1\n2\n');
            assert.strictEqual(await operation(root), undefined);
        });

        it('stops with conflicts, then aborts', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            git(root, 'checkout', '-q', '-b', 'feature');
            writeFile(root, 'a.txt', 'feature\n');
            commitAll(root, 'feature change');
            const pick = head(root);
            git(root, 'checkout', '-q', 'main');
            writeFile(root, 'a.txt', 'main\n');
            commitAll(root, 'main change');
            const before = head(root);
            await service.openProject(root);

            const result = await service.cherryPick(root, [pick]);
            assert.strictEqual(result.ok, false);
            assert.strictEqual(result.stopped, 'conflicts');
            assert.deepStrictEqual(result.conflicts, ['a.txt']);
            assert.strictEqual(await operation(root), 'cherry-pick');

            const continued = await service.continueOperation(root);
            assert.strictEqual(continued.ok, false, 'continue refuses unresolved conflicts');
            assert.deepStrictEqual(continued.conflicts, ['a.txt']);

            const aborted = await service.abortOperation(root);
            assert.ok(aborted.ok, aborted.error);
            assert.strictEqual(head(root), before);
            assert.strictEqual(readFile(root, 'a.txt'), 'main\n');
            assert.strictEqual(await operation(root), undefined);
        });

        it('resolves a conflict and continues; skips commits that became empty', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            git(root, 'checkout', '-q', '-b', 'feature');
            writeFile(root, 'a.txt', 'feature\n');
            commitAll(root, 'feature change');
            const pick = head(root);
            writeFile(root, 'b.txt', 'b\n');
            commitAll(root, 'add b');
            const addB = head(root);
            git(root, 'checkout', '-q', 'main');
            writeFile(root, 'a.txt', 'main\n');
            commitAll(root, 'main change');
            await service.openProject(root);

            const result = await service.cherryPick(root, [pick]);
            assert.strictEqual(result.stopped, 'conflicts');
            writeFile(root, 'a.txt', 'resolved\n');
            git(root, 'add', 'a.txt');
            const continued = await service.continueOperation(root);
            assert.ok(continued.ok, continued.error);
            assert.strictEqual(continued.stopped, undefined);
            assert.deepStrictEqual(subjects(root, 2), ['feature change', 'main change']);
            assert.strictEqual(await operation(root), undefined);

            // b.txt already has the same content: the pick of «add b» is empty and is skipped.
            writeFile(root, 'b.txt', 'b\n');
            commitAll(root, 'add b by hand');
            const empty = await service.cherryPick(root, [addB]);
            assert.ok(empty.ok, empty.error);
            assert.strictEqual(subjects(root, 1)[0], 'add b by hand');
            assert.strictEqual(await operation(root), undefined);
        });

        it('reverts several commits newest first without an editor', async () => {
            const { root, oids } = await linearRepo();
            const result = await service.revert(root, [oids[3], oids[2]]);
            assert.ok(result.ok, result.error);
            assert.deepStrictEqual(subjects(root, 2), ['Revert "c2"', 'Revert "c3"']);
            assert.ok(!fs.existsSync(path.join(root, 'two.txt')) && !fs.existsSync(path.join(root, 'three.txt')));
            assert.ok(fs.existsSync(path.join(root, 'one.txt')));
        });

        it('refuses unknown commits and option-like arguments', async () => {
            const { root } = await linearRepo();
            assert.match((await service.cherryPick(root, ['--abort'])).error ?? '', /Unknown commit/);
            assert.match((await service.revert(root, [])).error ?? '', /No commits/);
            assert.match((await service.reset(root, 'no-such-ref', 'hard')).error ?? '', /Unknown revision/);
        });
    });

    describe('reset', () => {

        it('soft keeps the changes staged, mixed unstaged, hard drops them', async () => {
            const { root, oids } = await linearRepo();
            const soft = await service.reset(root, oids[2], 'soft');
            assert.ok(soft.ok, soft.error);
            assert.strictEqual(head(root), oids[2]);
            assert.strictEqual(git(root, 'status', '--porcelain').trim(), 'A  three.txt');

            const mixed = await service.reset(root, oids[1], 'mixed');
            assert.ok(mixed.ok, mixed.error);
            assert.strictEqual(head(root), oids[1]);
            assert.deepStrictEqual(git(root, 'status', '--porcelain').trim().split('\n'), ['?? three.txt', '?? two.txt']);

            const hard = await service.reset(root, oids[0], 'hard');
            assert.ok(hard.ok, hard.error);
            assert.strictEqual(head(root), oids[0]);
            assert.ok(!fs.existsSync(path.join(root, 'one.txt')));
            // Untracked files stay (git reset --hard does not clean).
            assert.ok(fs.existsSync(path.join(root, 'two.txt')));
        });

        it('keep moves the branch but keeps local changes; refuses when they would be lost', async () => {
            const { root, oids } = await linearRepo();
            writeFile(root, 'base.txt', 'local change\n');
            const keep = await service.reset(root, oids[1], 'keep');
            assert.ok(keep.ok, keep.error);
            assert.strictEqual(head(root), oids[1]);
            assert.strictEqual(readFile(root, 'base.txt'), 'local change\n');
            assert.ok(!fs.existsSync(path.join(root, 'two.txt')));

            // A local change to a file that differs between HEAD and the target: --keep refuses.
            writeFile(root, 'one.txt', 'local\n');
            const refused = await service.reset(root, oids[0], 'keep');
            assert.strictEqual(refused.ok, false);
            assert.strictEqual(head(root), oids[1]);
        });
    });

    describe('interactive rebase', () => {

        const plan = async (root: string, oid: string): Promise<GitRebasePlan> => service.getRebasePlan(root, oid);
        const run = async (root: string, p: GitRebasePlan, entries: GitRebaseEntry[]) =>
            service.interactiveRebase({ repo: root, upstream: p.upstream, entries });

        it('builds the plan oldest first with full messages', async () => {
            const { root, oids } = await linearRepo();
            git(root, 'commit', '-q', '--amend', '-m', 'c3\n\nbody of c3');
            const p = await plan(root, oids[1]);
            assert.strictEqual(p.blocked, undefined);
            assert.strictEqual(p.upstream, oids[0]);
            assert.deepStrictEqual(p.commits.map(c => c.subject), ['c1', 'c2', 'c3']);
            assert.strictEqual(p.commits[2].message, 'c3\n\nbody of c3');
            assert.ok(p.commits[2].isHead);
            assert.strictEqual(p.commits[0].author, 'Forge Test');

            const root0 = await plan(root, oids[0]);
            assert.strictEqual(root0.upstream, undefined, 'the root commit rebases with --root');
            assert.strictEqual(root0.commits.length, 4);
        });

        it('blocks merges in range, detached HEAD, operations in progress and foreign commits', async () => {
            const { root, oids } = await linearRepo();
            git(root, 'checkout', '-q', '-b', 'side', oids[1]);
            writeFile(root, 'side.txt', 'side\n');
            commitAll(root, 'side');
            const side = head(root);
            git(root, 'checkout', '-q', 'main');
            assert.match((await plan(root, side)).blocked ?? '', /not in the current branch/);
            git(root, 'merge', '-q', '--no-edit', 'side');
            assert.match((await plan(root, oids[2])).blocked ?? '', /merge commit/);

            git(root, 'checkout', '-q', '--detach', 'HEAD');
            assert.match((await plan(root, oids[2])).blocked ?? '', /detached/);
            git(root, 'checkout', '-q', 'main');

            writeFile(root, 'base.txt', 'conflict on main\n');
            commitAll(root, 'main base');
            git(root, 'checkout', '-q', '-b', 'other', oids[0]);
            writeFile(root, 'base.txt', 'conflict on other\n');
            commitAll(root, 'other base');
            const other = head(root);
            git(root, 'checkout', '-q', 'main');
            assert.throws(() => git(root, 'cherry-pick', other));
            assert.match((await plan(root, oids[2])).blocked ?? '', /cherry-pick is in progress/);
            assert.match((await plan(root, 'nope')).blocked ?? '', /Unknown commit/);
        });

        it('rewords, squashes with a message, fixes up, drops and reorders', async () => {
            const { root, oids } = await linearRepo();
            writeFile(root, 'four.txt', 'c4\n');
            commitAll(root, 'c4');
            const c4 = head(root);
            const p = await plan(root, oids[1]);
            const result = await run(root, p, [
                { oid: oids[3], action: 'reword', message: 'c3 reworded\n\nwith body' },
                { oid: oids[1], action: 'pick' },
                { oid: c4, action: 'squash', message: 'c1 + c4' },
                { oid: oids[2], action: 'drop' }
            ]);
            assert.ok(result.ok, result.error);
            assert.strictEqual(result.stopped, undefined);
            assert.deepStrictEqual(subjects(root, 3), ['c1 + c4', 'c3 reworded', 'init']);
            assert.strictEqual(git(root, 'log', '-1', '--format=%B', 'HEAD~1').trim(), 'c3 reworded\n\nwith body');
            assert.ok(!fs.existsSync(path.join(root, 'two.txt')), 'c2 dropped');
            assert.ok(fs.existsSync(path.join(root, 'four.txt')) && fs.existsSync(path.join(root, 'one.txt')));
            assert.strictEqual(git(root, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
            assert.ok(!fs.existsSync(path.join(root, '.git', REBASE_MESSAGES_FOLDER)), 'message files removed');
            assert.strictEqual(await operation(root), undefined);
        });

        it('keeps git\'s combined message for squash without a message, the first message for fixup', async () => {
            const { root, oids } = await linearRepo();
            const p = await plan(root, oids[1]);
            const result = await run(root, p, [
                { oid: oids[1], action: 'pick' }, { oid: oids[2], action: 'squash' }, { oid: oids[3], action: 'fixup' }
            ]);
            assert.ok(result.ok, result.error);
            assert.deepStrictEqual(subjects(root, 2), ['c1', 'init']);
            assert.strictEqual(git(root, 'log', '-1', '--format=%B').trim(), 'c1\n\nc2');
        });

        it('rebases from the root commit', async () => {
            const { root, oids } = await linearRepo();
            const p = await plan(root, oids[0]);
            const result = await run(root, p, [
                { oid: oids[0], action: 'reword', message: 'root reworded' },
                { oid: oids[1], action: 'fixup' }, { oid: oids[2], action: 'pick' }, { oid: oids[3], action: 'pick' }
            ]);
            assert.ok(result.ok, result.error);
            assert.deepStrictEqual(git(root, 'log', '--format=%s').trim().split('\n'), ['c3', 'c2', 'root reworded']);
        });

        it('stops at edit and continues (with the local changes of the stop amended in)', async () => {
            const { root, oids } = await linearRepo();
            const p = await plan(root, oids[1]);
            const result = await run(root, p, [
                { oid: oids[1], action: 'edit' }, { oid: oids[2], action: 'reword', message: 'c2 new' }, { oid: oids[3], action: 'pick' }
            ]);
            assert.ok(result.ok, result.error);
            assert.strictEqual(result.stopped, 'edit');
            assert.strictEqual(await operation(root), 'rebase');
            assert.ok(fs.existsSync(path.join(root, '.git', REBASE_MESSAGES_FOLDER)), 'message files kept while stopped');

            writeFile(root, 'one.txt', 'c1 edited\n');
            git(root, 'add', 'one.txt');
            const continued = await service.continueOperation(root);
            assert.ok(continued.ok, continued.error);
            assert.strictEqual(continued.stopped, undefined);
            assert.deepStrictEqual(subjects(root, 3), ['c3', 'c2 new', 'c1']);
            assert.strictEqual(git(root, 'show', 'HEAD~2:one.txt'), 'c1 edited\n');
            assert.ok(!fs.existsSync(path.join(root, '.git', REBASE_MESSAGES_FOLDER)));
            assert.strictEqual(await operation(root), undefined);
        });

        it('stops on conflicts after a reorder; skip and abort', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', '0\n');
            commitAll(root, 'init');
            const init = head(root);
            writeFile(root, 'a.txt', '1\n');
            commitAll(root, 'one');
            const one = head(root);
            writeFile(root, 'a.txt', '2\n');
            commitAll(root, 'two');
            const two = head(root);
            await service.openProject(root);
            const p = await plan(root, one);

            const swapped = await run(root, p, [{ oid: two, action: 'pick' }, { oid: one, action: 'pick' }]);
            assert.strictEqual(swapped.ok, false);
            assert.strictEqual(swapped.stopped, 'conflicts');
            assert.deepStrictEqual(swapped.conflicts, ['a.txt']);
            assert.strictEqual(await operation(root), 'rebase');

            // Skipping «two» lets «one» apply cleanly.
            const skipped = await service.skipOperation(root);
            assert.ok(skipped.ok, skipped.error);
            assert.strictEqual(skipped.stopped, undefined);
            assert.deepStrictEqual(git(root, 'log', '--format=%s').trim().split('\n'), ['one', 'init']);

            // Again from scratch, then abort: back where we were.
            git(root, 'reset', '-q', '--hard', two);
            const again = await run(root, await plan(root, one), [{ oid: two, action: 'pick' }, { oid: one, action: 'pick' }]);
            assert.strictEqual(again.stopped, 'conflicts');
            const aborted = await service.abortOperation(root);
            assert.ok(aborted.ok, aborted.error);
            assert.strictEqual(head(root), two);
            assert.strictEqual(await operation(root), undefined);
            assert.notStrictEqual(init, two);
        });

        it('refuses invalid entries without touching the repository', async () => {
            const { root, oids } = await linearRepo();
            const p = await plan(root, oids[1]);
            const before = head(root);
            const squashFirst = await run(root, p, [
                { oid: oids[1], action: 'squash' }, { oid: oids[2], action: 'pick' }, { oid: oids[3], action: 'pick' }
            ]);
            assert.match(squashFirst.error ?? '', /first commit/);
            const missing = await run(root, p, [{ oid: oids[1], action: 'pick' }, { oid: oids[2], action: 'pick' }]);
            assert.match(missing.error ?? '', /missing/);
            assert.strictEqual(head(root), before);
            assert.strictEqual(await operation(root), undefined);
        });

        it('autostashes local changes', async () => {
            const { root, oids } = await linearRepo();
            writeFile(root, 'base.txt', 'dirty\n');
            const p = await plan(root, oids[2]);
            const result = await run(root, p, [{ oid: oids[3], action: 'pick' }, { oid: oids[2], action: 'pick' }]);
            assert.ok(result.ok, result.error);
            assert.deepStrictEqual(subjects(root, 2), ['c2', 'c3']);
            assert.strictEqual(readFile(root, 'base.txt'), 'dirty\n');
        });
    });

    it('continue of a merge commits it without an editor', async () => {
        const root = initRepo();
        writeFile(root, 'a.txt', 'a\n');
        commitAll(root, 'init');
        git(root, 'checkout', '-q', '-b', 'feature');
        writeFile(root, 'a.txt', 'feature\n');
        commitAll(root, 'feature');
        git(root, 'checkout', '-q', 'main');
        writeFile(root, 'a.txt', 'main\n');
        commitAll(root, 'main');
        await service.openProject(root);
        assert.throws(() => git(root, 'merge', 'feature'));
        assert.strictEqual((await service.skipOperation(root)).ok, false, 'a merge cannot be skipped');
        writeFile(root, 'a.txt', 'merged\n');
        git(root, 'add', 'a.txt');
        const continued = await service.continueOperation(root);
        assert.ok(continued.ok, continued.error);
        assert.strictEqual(git(root, 'log', '-1', '--format=%P').trim().split(' ').length, 2);
        assert.strictEqual(await operation(root), undefined);
        assert.match((await service.continueOperation(root)).error ?? '', /No merge, rebase/);
    });
});
