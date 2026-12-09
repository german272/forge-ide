import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { GitStatus } from '../../common/git-protocol.js';
import { computeLineChanges } from '../../common/line-diff.js';
import { computeLineChangesInWorker } from './content.js';
import { GitService } from './git-service.js';
import { cleanupTemps, commitAll, git, initRepo, readFile, setupGitTestEnv, tempDir, waitFor, writeFile } from './test-git-env.js';

describe('GitService (integration with real git)', function (): void {
    this.timeout(20_000);

    let service: GitService;
    let statuses: GitStatus[];

    before(() => setupGitTestEnv());
    beforeEach(() => {
        service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
        statuses = [];
        service.onDidChangeStatus.on(status => statuses.push(status));
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    const statusOf = async (repo: string): Promise<GitStatus> => (await service.getStatus(repo))!;
    const changes = async (repo: string): Promise<string[]> => (await statusOf(repo)).changes.map(c => `${c.xy} ${c.path}`);

    describe('repositories and status', () => {

        it('finds the main repository, nested repos and the repo of a sub-folder project', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            writeFile(root, '.gitignore', 'ignored/\nnode_modules/\n');
            commitAll(root, 'init');
            const inner = path.join(root, 'packages', 'inner');
            fs.mkdirSync(inner, { recursive: true });
            initRepo(inner);
            writeFile(inner, 'x.txt', 'x\n');
            fs.mkdirSync(path.join(root, 'ignored', 'deep'), { recursive: true });
            initRepo(path.join(root, 'ignored', 'deep'));
            fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
            initRepo(path.join(root, 'node_modules', 'pkg'));

            const repos = await service.openProject(root);
            assert.deepStrictEqual(repos.map(r => [r.kind, r.name, r.root]), [['main', path.basename(root), root], ['nested', 'packages/inner', inner]]);
            assert.strictEqual(repos[0].gitDir, path.join(root, '.git'));
            // The outer status does not list the inner repository.
            assert.deepStrictEqual(await changes(root), []);
            assert.deepStrictEqual(await changes(inner), ['?? x.txt']);

            const sub = path.join(root, 'packages');
            const subRepos = await service.openProject(sub);
            assert.deepStrictEqual(subRepos.map(r => r.root), [root, inner]);
            await service.closeProject(sub);
            assert.ok(service.isOpen(root), 'still open by the first project');
            await service.closeProject(root);
            assert.ok(!service.isOpen(root) && !service.isOpen(inner));
        });

        it('maps physical paths back to the path the project was opened with', async () => {
            const root = initRepo();
            const link = path.join(tempDir(), 'link');
            fs.symlinkSync(root, link);
            const repos = await service.openProject(link);
            assert.strictEqual(repos[0].root, link);
        });

        it('reports branch, operation-free status; incremental refresh is fast and deduplicated', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            writeFile(root, 'dir/b.txt', 'b\n');
            commitAll(root, 'init');
            await service.openProject(root);
            const first = await statusOf(root);
            assert.strictEqual(first.branch.head, 'main');
            assert.ok(first.branch.oid);
            assert.deepStrictEqual(first.changes, []);

            writeFile(root, 'dir/b.txt', 'changed\n');
            writeFile(root, 'a.txt', 'also changed, but not refreshed\n');
            const started = Date.now();
            await service.refresh(root, ['dir/b.txt']);
            const elapsed = Date.now() - started;
            assert.ok(elapsed < 300, `refresh took ${elapsed} ms`);
            assert.deepStrictEqual(await changes(root), ['.M dir/b.txt'], 'only the refreshed path was recomputed');
            const generation = (await statusOf(root)).generation;
            assert.ok(generation > first.generation);

            const count = statuses.length;
            await service.refresh(root, ['dir/b.txt']);
            assert.strictEqual(statuses.length, count, 'identical status is not published again');

            await service.refresh(root);
            assert.deepStrictEqual(await changes(root), ['.M a.txt', '.M dir/b.txt']);
            await assert.rejects(service.refresh(root, ['../outside']), /outside/);
            await assert.rejects(service.refresh('/not/open'), /Not an open repository/);
        });

        it('detects a merge in progress', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'base\n');
            commitAll(root, 'base');
            git(root, 'checkout', '-q', '-b', 'other');
            writeFile(root, 'a.txt', 'other\n');
            commitAll(root, 'other');
            git(root, 'checkout', '-q', 'main');
            writeFile(root, 'a.txt', 'main\n');
            commitAll(root, 'main');
            await service.openProject(root);
            const result = await service.merge(root, 'other');
            assert.strictEqual(result.ok, false);
            assert.deepStrictEqual(result.conflicts, ['a.txt']);
            const status = await statusOf(root);
            assert.strictEqual(status.operation, 'merge');
            assert.deepStrictEqual(status.changes.map(c => c.kind), ['conflict']);
        });
    });

    describe('watcher', () => {

        it('picks up file edits and an external git commit', async () => {
            const watching = new GitService({ forgeHome: tempDir('forge-home-'), watchDebounceMs: 100 });
            try {
                const root = initRepo();
                writeFile(root, 'a.txt', 'a\n');
                commitAll(root, 'init');
                const seen: GitStatus[] = [];
                watching.onDidChangeStatus.on(status => seen.push(status));
                await watching.openProject(root);
                await waitFor(() => seen.length > 0, 5000, 'first status');
                await new Promise(resolve => setTimeout(resolve, 200));
                writeFile(root, 'a.txt', 'edited\n');
                await waitFor(() => seen[seen.length - 1].changes.length === 1, 5000, 'edit seen');
                git(root, 'commit', '-q', '-am', 'external');
                await waitFor(() => seen[seen.length - 1].changes.length === 0, 5000, 'external commit seen');
                const head = git(root, 'rev-parse', 'HEAD').trim();
                assert.strictEqual(seen[seen.length - 1].branch.oid, head);
            } finally {
                watching.dispose();
            }
        });
    });

    describe('commit', () => {

        const lines = (count: number, change: (i: number) => string | undefined = () => undefined): string =>
            Array.from({ length: count }, (_, i) => change(i + 1) ?? `line ${i + 1}`).join('\n') + '\n';

        it('commits whole files (new, deleted, renamed) and leaves other staged work alone', async () => {
            const root = initRepo();
            writeFile(root, 'keep.txt', 'k\n');
            writeFile(root, 'old name.txt', 'rename me\n');
            writeFile(root, 'del.txt', 'd\n');
            writeFile(root, 'staged.txt', 's\n');
            commitAll(root, 'init');
            await service.openProject(root);
            git(root, 'mv', 'old name.txt', 'new näme.txt');
            fs.unlinkSync(path.join(root, 'del.txt'));
            writeFile(root, 'added.txt', 'new\n');
            writeFile(root, 'staged.txt', 's2\n');
            git(root, 'add', 'staged.txt');
            await service.refresh(root);

            const result = await service.commit({
                repo: root, message: 'feat: files\n\nbody', amend: false, runHooks: true,
                files: [{ path: 'new näme.txt', origPath: 'old name.txt' }, { path: 'del.txt' }, { path: 'added.txt' }]
            });
            assert.ok(result.ok, result.error);
            assert.strictEqual(result.oid, git(root, 'rev-parse', 'HEAD').trim());
            assert.strictEqual(git(root, '-c', 'core.quotePath=false', 'show', '--name-status', '--format=%s', 'HEAD').trim(),
                'feat: files\n\nA\tadded.txt\nD\tdel.txt\nR100\told name.txt\tnew näme.txt');
            assert.deepStrictEqual(await changes(root), ['M. staged.txt'], 'the user\'s staged file stays staged and uncommitted');
            assert.strictEqual(await service.getHeadMessage(root), 'feat: files\n\nbody');
        });

        it('partially commits one of two hunks; the other stays a working tree change', async () => {
            const root = initRepo();
            writeFile(root, 'f.txt', lines(20));
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'f.txt', lines(20, i => (i === 2 ? 'TWO' : i === 18 ? 'EIGHTEEN' : undefined)));
            const diff = await service.getFileDiff(root, 'f.txt');
            assert.strictEqual(diff.hunks.length, 2);
            const result = await service.commit({ repo: root, message: 'partial', amend: false, runHooks: true, files: [{ path: 'f.txt', hunks: [diff.hunks[1].id] }] });
            assert.ok(result.ok, result.error);
            assert.strictEqual(git(root, 'show', 'HEAD:f.txt'), lines(20, i => (i === 18 ? 'EIGHTEEN' : undefined)));
            assert.strictEqual(readFile(root, 'f.txt'), lines(20, i => (i === 2 ? 'TWO' : i === 18 ? 'EIGHTEEN' : undefined)));
            const remaining = await service.getFileDiff(root, 'f.txt');
            assert.deepStrictEqual(remaining.hunks.map(h => h.newText), [['TWO']]);
            assert.deepStrictEqual(await changes(root), ['.M f.txt']);
        });

        it('partial commit with an insertion skipped and a later hunk included, and without final newline', async () => {
            const root = initRepo();
            writeFile(root, 'f.txt', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nlast');
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'f.txt', 'a\nNEW1\nNEW2\nb\nc\nd\ne\nf\ng\nh\ni\nlast!');
            const diff = await service.getFileDiff(root, 'f.txt');
            assert.strictEqual(diff.hunks.length, 2);
            const result = await service.commit({ repo: root, message: 'last line', amend: false, runHooks: true, files: [{ path: 'f.txt', hunks: [diff.hunks[1].id] }] });
            assert.ok(result.ok, result.error);
            assert.strictEqual(git(root, 'show', 'HEAD:f.txt'), 'a\nb\nc\nd\ne\nf\ng\nh\ni\nlast!');
        });

        it('refuses stale hunks', async () => {
            const root = initRepo();
            writeFile(root, 'f.txt', lines(5));
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'f.txt', lines(5, i => (i === 3 ? 'x' : undefined)));
            const diff = await service.getFileDiff(root, 'f.txt');
            writeFile(root, 'f.txt', lines(5, i => (i === 3 ? 'y' : undefined)));
            const head = git(root, 'rev-parse', 'HEAD').trim();
            const result = await service.commit({ repo: root, message: 'stale', amend: false, runHooks: true, files: [{ path: 'f.txt', hunks: [diff.hunks[0].id] }] });
            assert.strictEqual(result.ok, false);
            assert.deepStrictEqual(result.staleHunks, [diff.hunks[0].id]);
            assert.strictEqual(git(root, 'rev-parse', 'HEAD').trim(), head);
        });

        it('amends, and commits in an empty repository', async () => {
            const root = initRepo();
            await service.openProject(root);
            writeFile(root, 'first.txt', '1\n');
            const first = await service.commit({ repo: root, message: 'first', amend: false, runHooks: true, files: [{ path: 'first.txt' }] });
            assert.ok(first.ok, first.error);
            writeFile(root, 'second.txt', '2\n');
            const amended = await service.commit({ repo: root, message: 'first, amended', amend: true, runHooks: true, files: [{ path: 'second.txt' }] });
            assert.ok(amended.ok, amended.error);
            assert.strictEqual(git(root, 'rev-list', '--count', 'HEAD').trim(), '1');
            assert.strictEqual(git(root, 'log', '-1', '--format=%s').trim(), 'first, amended');
            assert.deepStrictEqual(git(root, 'ls-tree', '--name-only', 'HEAD').trim().split('\n'), ['first.txt', 'second.txt']);
        });

        it('a failing pre-commit hook → hookFailed with its output; --no-verify skips it', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            const hook = path.join(root, '.git', 'hooks', 'pre-commit');
            fs.writeFileSync(hook, '#!/bin/sh\necho "lint: 3 problems" >&2\nexit 1\n', { mode: 0o755 });
            await service.openProject(root);
            writeFile(root, 'a.txt', 'b\n');
            const failed = await service.commit({ repo: root, message: 'x', amend: false, runHooks: true, files: [{ path: 'a.txt' }] });
            assert.strictEqual(failed.ok, false);
            assert.strictEqual(failed.hookFailed, true);
            assert.match(failed.error ?? '', /lint: 3 problems/);
            assert.deepStrictEqual(await changes(root), ['.M a.txt'], 'nothing was committed or staged');
            const skipped = await service.commit({ repo: root, message: 'x', amend: false, runHooks: false, files: [{ path: 'a.txt' }] });
            assert.ok(skipped.ok, skipped.error);
        });

        it('cancelCommit stops a slow hook with its child processes; nothing is committed', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            const pidFile = path.join(tempDir('forge-hook-pid-'), 'pid');
            const hook = path.join(root, '.git', 'hooks', 'pre-commit');
            // A hook that starts a long child (like lint-staged → eslint) and waits for it.
            fs.writeFileSync(hook, `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\nwait\n`, { mode: 0o755 });
            await service.openProject(root);
            writeFile(root, 'a.txt', 'b\n');
            const started = Date.now();
            const pending = service.commit({ repo: root, message: 'x', amend: false, runHooks: true, files: [{ path: 'a.txt' }] });
            await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim().length > 0);
            const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
            service.cancelCommit(root);
            const result = await pending;
            assert.strictEqual(result.ok, false);
            assert.strictEqual(result.cancelled, true);
            assert.ok(Date.now() - started < 10_000, 'did not wait for the hook');
            assert.strictEqual(git(root, 'rev-list', '--count', 'HEAD').trim(), '1');
            assert.deepStrictEqual(await changes(root), ['.M a.txt'], 'nothing was committed or staged');
            await waitFor(() => {
                try {
                    process.kill(childPid, 0);
                    return false;
                } catch {
                    return true;
                }
            });
        });

        it('cancelCommit without a running commit does nothing', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            await service.openProject(root);
            service.cancelCommit(root);
            writeFile(root, 'a.txt', 'b\n');
            const result = await service.commit({ repo: root, message: 'after', amend: false, runHooks: true, files: [{ path: 'a.txt' }] });
            assert.ok(result.ok, result.error);
        });

        it('finds TODOs in the added lines that would be committed', async () => {
            const root = initRepo();
            writeFile(root, 'a.ts', 'const a = 1;\n// TODO old\n');
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'a.ts', 'const a = 1;\n// TODO old\n// FIXME new one\n');
            writeFile(root, 'n.ts', 'x\n// TODO untracked\n');
            const todos = await service.findTodos(root, [{ path: 'a.ts' }, { path: 'n.ts' }]);
            assert.deepStrictEqual(todos, [{ path: 'a.ts', line: 3, text: '// FIXME new one' }, { path: 'n.ts', line: 2, text: '// TODO untracked' }]);
        });
    });

    describe('content and gutter', () => {

        it('shows files at revisions, diffs untracked files, computes gutter ranges', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'one\ntwo\nthree\n');
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'a.txt', 'one\nTWO\nthree\nfour\n');
            git(root, 'add', 'a.txt');
            writeFile(root, 'a.txt', 'one\nTWO\nthree\nfour\nfive\n');
            assert.strictEqual(await service.showFile(root, 'a.txt', 'HEAD'), 'one\ntwo\nthree\n');
            assert.strictEqual(await service.showFile(root, 'a.txt', ':'), 'one\nTWO\nthree\nfour\n');
            assert.strictEqual(await service.showFile(root, 'missing.txt', 'HEAD'), undefined);

            const gutter = await service.getLineChanges({ repo: root, path: 'a.txt' });
            assert.strictEqual(gutter.tracked, true);
            assert.deepStrictEqual(gutter.changes.map(c => [c.kind, c.startLine, c.lineCount]), [['modified', 2, 1], ['added', 4, 2]]);
            const edited = await service.getLineChanges({ repo: root, path: 'a.txt', text: 'one\nthree\n' });
            assert.deepStrictEqual(edited.changes, [{ kind: 'deleted', startLine: 1, lineCount: 0, baseText: ['two'], baseStart: 2 }]);

            writeFile(root, 'new.txt', 'n1\nn2');
            const untracked = await service.getLineChanges({ repo: root, path: 'new.txt' });
            assert.deepStrictEqual(untracked, { tracked: false, changes: [{ kind: 'added', startLine: 1, lineCount: 2, baseText: [], baseStart: 1 }] });
            const newDiff = await service.getFileDiff(root, 'new.txt');
            assert.deepStrictEqual(newDiff.hunks.map(h => [h.oldStart, h.oldLines, h.newStart, h.newLines, h.newText]), [[0, 0, 1, 2, ['n1', 'n2']]]);

            fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
            git(root, 'add', 'bin.dat');
            git(root, 'commit', '-q', '-m', 'bin');
            fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 4]));
            const binary = await service.getFileDiff(root, 'bin.dat');
            assert.strictEqual(binary.binary, true);
            assert.deepStrictEqual(binary.hunks, []);
        });

        it('computes large diffs in a worker with the same result', async () => {
            const base = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') + '\n';
            const current = base.replace('line 10\n', 'line ten\n').replace('line 1500\n', '');
            assert.deepStrictEqual(await computeLineChangesInWorker(base, current), computeLineChanges(base, current));
        });
    });

    describe('rollback and add', () => {

        it('restores modified files, unstages added ones, deletes only with deleteAdded', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            writeFile(root, 'r.txt', 'r\n');
            commitAll(root, 'init');
            await service.openProject(root);
            writeFile(root, 'a.txt', 'changed\n');
            writeFile(root, 'added.txt', 'added\n');
            git(root, 'add', 'added.txt');
            writeFile(root, 'untracked.txt', 'u\n');
            git(root, 'mv', 'r.txt', 'moved.txt');
            await service.refresh(root);
            const result = await service.rollback(root, ['a.txt', 'added.txt', 'untracked.txt', 'moved.txt']);
            assert.ok(result.ok, result.error);
            assert.strictEqual(readFile(root, 'a.txt'), 'a\n');
            assert.strictEqual(readFile(root, 'r.txt'), 'r\n');
            assert.ok(!fs.existsSync(path.join(root, 'moved.txt')));
            assert.deepStrictEqual(await changes(root), ['?? added.txt', '?? untracked.txt']);
            const deleting = await service.rollback(root, ['added.txt', 'untracked.txt'], { deleteAdded: true });
            assert.ok(deleting.ok, deleting.error);
            assert.deepStrictEqual(await changes(root), []);
            writeFile(root, 'later.txt', 'l\n');
            await service.refresh(root, ['later.txt']);
            assert.ok((await service.add(root, ['later.txt'])).ok);
            assert.deepStrictEqual(await changes(root), ['A. later.txt']);
        });
    });

    describe('branches, push, pull', () => {

        /** A bare "origin" with one commit and a clone of it. */
        const setupRemote = (): { bare: string; clone: string; other: string } => {
            const bare = tempDir('forge-bare-');
            git(bare, 'init', '-q', '--bare', '-b', 'main');
            const seed = initRepo();
            writeFile(seed, 'a.txt', '1\n2\n3\n');
            commitAll(seed, 'seed');
            git(seed, 'remote', 'add', 'origin', bare);
            git(seed, 'push', '-q', 'origin', 'main');
            const clone = path.join(tempDir(), 'clone');
            git(path.dirname(clone), 'clone', '-q', bare, clone);
            const other = path.join(tempDir(), 'other');
            git(path.dirname(other), 'clone', '-q', bare, other);
            return { bare, clone, other };
        };

        it('lists branches with upstream and ahead/behind, recent branches, remotes; checkout and new branch', async () => {
            const { clone } = setupRemote();
            await service.openProject(clone);
            assert.ok((await service.createBranch(clone, 'feature', 'HEAD', true)).ok);
            writeFile(clone, 'f.txt', 'f\n');
            commitAll(clone, 'feature work');
            assert.ok((await service.checkout({ repo: clone, ref: 'main' })).ok);
            assert.ok((await service.checkout({ repo: clone, ref: 'HEAD', newBranch: 'bugfix' })).ok);
            assert.ok((await service.checkout({ repo: clone, ref: 'main' })).ok);
            writeFile(clone, 'a.txt', '1\n2\n3\n4\n');
            commitAll(clone, 'local');

            const branches = await service.getBranches(clone);
            assert.strictEqual(branches.current, 'main');
            assert.deepStrictEqual(branches.recent, ['bugfix', 'feature']);
            const main = branches.local.find(b => b.name === 'main')!;
            assert.deepStrictEqual([main.upstream, main.ahead, main.behind, main.current], ['origin/main', 1, 0, true]);
            assert.ok(main.committedAt && main.committedAt > 0);
            assert.deepStrictEqual(branches.remote.map(b => b.name), ['origin/main']);
            assert.deepStrictEqual((await service.getRemotes(clone)).map(r => r.name), ['origin']);
            assert.deepStrictEqual((await service.diffRefs(clone, 'main', 'feature')).map(c => `${c.kind}:${c.path}`), ['added:f.txt']);

            assert.ok((await service.renameBranch(clone, 'bugfix', 'bugfix-2')).ok);
            assert.ok((await service.deleteBranch(clone, 'bugfix-2', { force: false })).ok);
            assert.strictEqual((await service.deleteBranch(clone, 'feature', { force: false })).ok, false, 'unmerged branch needs force');
            assert.ok((await service.deleteBranch(clone, 'feature', { force: true })).ok);
            assert.strictEqual((await statusOf(clone)).branch.ahead, 1);
        });

        it('checks out a remote branch as a tracking local branch', async () => {
            const { clone, other } = setupRemote();
            git(other, 'checkout', '-q', '-b', 'topic');
            writeFile(other, 't.txt', 't\n');
            commitAll(other, 'topic');
            git(other, 'push', '-q', 'origin', 'topic');
            await service.openProject(clone);
            assert.ok((await service.fetch(clone)).ok);
            const info = await service.getFetchInfo(clone);
            assert.ok(info.lastFetchAt && !info.running);
            const result = await service.checkout({ repo: clone, ref: 'origin/topic' });
            assert.ok(result.ok, result.error);
            const branches = await service.getBranches(clone);
            assert.strictEqual(branches.current, 'topic');
            assert.strictEqual(branches.local.find(b => b.name === 'topic')?.upstream, 'origin/topic');
        });

        it('pushes to a bare repository; outgoing commits and new branches', async () => {
            const { bare, clone } = setupRemote();
            await service.openProject(clone);
            writeFile(clone, 'b.txt', 'b\n');
            commitAll(clone, 'second');
            writeFile(clone, 'c.txt', 'c\n');
            commitAll(clone, 'third');
            const outgoing = await service.getOutgoing({ repo: clone, branch: 'main', remote: 'origin', remoteBranch: 'main' });
            assert.deepStrictEqual(outgoing.commits.map(c => c.subject), ['third', 'second']);
            assert.strictEqual(outgoing.newBranch, false);
            const pushed = await service.push({ repo: clone, branch: 'main', remote: 'origin', remoteBranch: 'main', force: 'none', setUpstream: false });
            assert.ok(pushed.ok, pushed.error);
            assert.strictEqual(git(bare, 'rev-parse', 'main').trim(), git(clone, 'rev-parse', 'HEAD').trim());
            assert.deepStrictEqual((await service.getOutgoing({ repo: clone, branch: 'main', remote: 'origin', remoteBranch: 'main' })).commits, []);

            await service.createBranch(clone, 'new-branch', 'HEAD', true);
            writeFile(clone, 'n.txt', 'n\n');
            commitAll(clone, 'on new branch');
            const fresh = await service.getOutgoing({ repo: clone, branch: 'new-branch', remote: 'origin', remoteBranch: 'new-branch' });
            assert.strictEqual(fresh.newBranch, true);
            assert.deepStrictEqual(fresh.commits.map(c => c.subject), ['on new branch']);
            const created = await service.push({ repo: clone, branch: 'new-branch', remote: 'origin', remoteBranch: 'new-branch', force: 'none', setUpstream: true });
            assert.ok(created.ok, created.error);
            assert.strictEqual((await service.getBranches(clone)).local.find(b => b.name === 'new-branch')?.upstream, 'origin/new-branch');
            const removed = await service.deleteBranch(clone, 'origin/new-branch', { force: false, remote: true });
            assert.ok(removed.ok, removed.error);
            assert.strictEqual(git(bare, 'branch', '--list', 'new-branch').trim(), '');
        });

        it('pulls with merge and with rebase; conflicts are listed', async () => {
            const { clone, other } = setupRemote();
            await service.openProject(clone);
            writeFile(other, 'remote.txt', 'r\n');
            commitAll(other, 'remote change');
            git(other, 'push', '-q', 'origin', 'main');
            writeFile(clone, 'local.txt', 'l\n');
            commitAll(clone, 'local change');
            const merged = await service.pull({ repo: clone, mode: 'merge' });
            assert.ok(merged.ok, merged.error);
            assert.strictEqual(git(clone, 'rev-list', '--count', '--merges', 'HEAD').trim(), '1');

            writeFile(other, 'remote2.txt', 'r\n');
            git(other, 'pull', '-q', '--no-rebase');
            commitAll(other, 'remote change 2');
            git(other, 'push', '-q', 'origin', 'main');
            writeFile(clone, 'local2.txt', 'l\n');
            commitAll(clone, 'local change 2');
            const rebased = await service.pull({ repo: clone, mode: 'rebase' });
            assert.ok(rebased.ok, rebased.error);
            // The unpushed merge is dropped: both local commits are replayed on top of the remote.
            assert.deepStrictEqual(git(clone, 'log', '-3', '--format=%s').trim().split('\n'), ['local change 2', 'local change', 'remote change 2']);
            assert.strictEqual(git(clone, 'rev-list', '--count', '--merges', 'HEAD').trim(), '0');

            git(other, 'pull', '-q', '--no-rebase');
            writeFile(other, 'a.txt', 'theirs\n');
            commitAll(other, 'theirs');
            git(other, 'push', '-q', 'origin', 'main');
            writeFile(clone, 'a.txt', 'ours\n');
            commitAll(clone, 'ours');
            const conflicted = await service.pull({ repo: clone, mode: 'merge' });
            assert.strictEqual(conflicted.ok, false);
            assert.deepStrictEqual(conflicted.conflicts, ['a.txt']);
            assert.strictEqual((await statusOf(clone)).operation, 'merge');
        });
    });

    describe('console', () => {

        it('logs commands with output and exit code; background commands as one line; per project', async () => {
            const root = initRepo();
            writeFile(root, 'a.txt', 'a\n');
            commitAll(root, 'init');
            await service.openProject(root);
            await service.refresh(root);
            git(root, 'remote', 'add', 'origin', 'https://user:hunter2@example.invalid/x.git');
            await service.checkout({ repo: root, ref: 'HEAD', newBranch: 'side' });
            const items = service.getConsole(root);
            const checkout = items.find(i => i.entry.commandLine === 'git checkout -b side HEAD --')!;
            assert.ok(checkout, items.map(i => i.entry.commandLine).join('\n'));
            assert.strictEqual(checkout.exitCode, 0);
            assert.match(checkout.output, /Switched to a new branch 'side'/);
            assert.ok(checkout.durationMs !== undefined);
            const status = items.find(i => i.entry.commandLine.startsWith('git status'))!;
            assert.strictEqual(status.entry.background, true);
            assert.strictEqual(status.output, '');
            const fetch = await service.fetch(root);
            assert.strictEqual(fetch.ok, false);
            const all = service.getConsole(root).map(i => `${i.entry.commandLine}\n${i.output}`).join('\n');
            assert.ok(!all.includes('hunter2'), 'credentials are masked');
            assert.deepStrictEqual(service.getConsole('/some/other/project'), []);
        });
    });
});
