import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { GitService } from '../git-service.js';
import { cleanupTemps, commitAll, git, initRepo, readFile, setupGitTestEnv, tempDir, writeFile } from '../test-git-env.js';

describe('Stash and Shelf (integration with real git)', function (): void {
    this.timeout(30_000);

    let service: GitService;
    let forgeHome: string;
    const projectId = 'project-1';

    before(() => setupGitTestEnv());
    beforeEach(() => {
        forgeHome = tempDir('forge-home-');
        service = new GitService({ forgeHome, watch: false });
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    async function repoWithFiles(): Promise<string> {
        const root = initRepo();
        writeFile(root, 'a.txt', 'a1\na2\na3\n');
        writeFile(root, 'b.txt', 'b1\n');
        writeFile(root, 'dir/c.txt', 'c1\n');
        commitAll(root, 'init');
        await service.openProject(root);
        return root;
    }

    const porcelain = (root: string): string => git(root, 'status', '--porcelain').trim();

    describe('stash', () => {

        it('stashes with a message, lists and pops it back', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\nchanged\na3\n');
            const stashed = await service.stash({ repo: root, message: 'my work', includeUntracked: false, keepIndex: false });
            assert.ok(stashed.ok, stashed.error);
            assert.strictEqual(porcelain(root), '');

            const stashes = await service.getStashes(root);
            assert.strictEqual(stashes.length, 1);
            assert.strictEqual(stashes[0].ref, 'stash@{0}');
            assert.strictEqual(stashes[0].message, 'my work');
            assert.strictEqual(stashes[0].branch, 'main');
            assert.ok(Math.abs(stashes[0].date - Date.now()) < 60_000);
            assert.deepStrictEqual((await service.getStashChanges(root, 'stash@{0}')).map(c => [c.kind, c.path]), [['modified', 'a.txt']]);

            const popped = await service.unstash({ repo: root, ref: 'stash@{0}', pop: true, reinstateIndex: false });
            assert.ok(popped.ok, popped.error);
            assert.strictEqual(readFile(root, 'a.txt'), 'a1\nchanged\na3\n');
            assert.deepStrictEqual(await service.getStashes(root), []);
        });

        it('includes untracked files (listed from stash^3) and keeps the index', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'b.txt', 'staged\n');
            git(root, 'add', 'b.txt');
            writeFile(root, 'a.txt', 'unstaged\n');
            writeFile(root, 'new.txt', 'new\n');
            const stashed = await service.stash({ repo: root, includeUntracked: true, keepIndex: true });
            assert.ok(stashed.ok, stashed.error);
            // keep-index: the staged change stays; the rest (and the untracked file) is stashed.
            assert.strictEqual(porcelain(root), 'M  b.txt');
            assert.ok(!fs.existsSync(path.join(root, 'new.txt')));
            const [entry] = await service.getStashes(root);
            assert.ok(entry.message.startsWith('WIP on main:'));
            const changes = await service.getStashChanges(root, entry.ref);
            assert.deepStrictEqual(changes.map(c => [c.kind, c.path]), [['modified', 'a.txt'], ['modified', 'b.txt'], ['untracked', 'new.txt']]);

            git(root, 'reset', '-q', '--hard');
            const applied = await service.unstash({ repo: root, ref: entry.ref, pop: false, reinstateIndex: true });
            assert.ok(applied.ok, applied.error);
            assert.strictEqual(readFile(root, 'new.txt'), 'new\n');
            assert.strictEqual(git(root, 'diff', '--cached', '--name-only').trim(), 'b.txt');
            assert.strictEqual((await service.getStashes(root)).length, 1, 'apply keeps the stash');
        });

        it('reports conflicts on pop and keeps the stash', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\nstashed\na3\n');
            assert.ok((await service.stash({ repo: root, includeUntracked: false, keepIndex: false })).ok);
            writeFile(root, 'a.txt', 'a1\ncommitted\na3\n');
            commitAll(root, 'conflicting');
            const popped = await service.unstash({ repo: root, ref: 'stash@{0}', pop: true, reinstateIndex: false });
            assert.strictEqual(popped.ok, false);
            assert.strictEqual(popped.stopped, 'conflicts');
            assert.deepStrictEqual(popped.conflicts, ['a.txt']);
            assert.strictEqual((await service.getStashes(root)).length, 1);
        });

        it('says when there is nothing to stash; drops, clears and unstashes as a branch', async () => {
            const root = await repoWithFiles();
            const nothing = await service.stash({ repo: root, includeUntracked: false, keepIndex: false });
            assert.strictEqual(nothing.ok, false);
            for (const content of ['one\n', 'two\n', 'three\n']) {
                writeFile(root, 'b.txt', content);
                assert.ok((await service.stash({ repo: root, message: content.trim(), includeUntracked: false, keepIndex: false })).ok);
            }
            assert.deepStrictEqual((await service.getStashes(root)).map(s => s.message), ['three', 'two', 'one']);
            assert.ok((await service.dropStash(root, 'stash@{1}')).ok);
            assert.deepStrictEqual((await service.getStashes(root)).map(s => s.message), ['three', 'one']);

            const branched = await service.unstash({ repo: root, ref: 'stash@{1}', pop: true, reinstateIndex: false, branch: 'from-stash' });
            assert.ok(branched.ok, branched.error);
            assert.strictEqual(git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'from-stash');
            assert.strictEqual(readFile(root, 'b.txt'), 'one\n');
            assert.deepStrictEqual((await service.getStashes(root)).map(s => s.message), ['three']);

            assert.ok((await service.clearStashes(root)).ok);
            assert.deepStrictEqual(await service.getStashes(root), []);
            await assert.rejects(service.dropStash(root, '--all'));
        });
    });

    describe('shelf', () => {

        it('shelves modified, deleted, untracked and binary files with rollback, then unshelves everything', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\nshelved\na3\n');
            fs.rmSync(path.join(root, 'b.txt'));
            writeFile(root, 'dir/new file.txt', 'brand new\n');
            const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 255, 254]);
            fs.writeFileSync(path.join(root, 'img.png'), png);
            await service.refresh(root);

            const result = await service.shelve({ projectId, repo: root, name: 'Work in progress', paths: ['a.txt', 'b.txt', 'dir/new file.txt', 'img.png'], rollback: true });
            assert.ok(result.ok, result.error);
            assert.ok(result.shelf);
            assert.strictEqual(porcelain(root), '', 'rolled back');
            assert.ok(!fs.existsSync(path.join(root, 'img.png')));

            const shelves = await service.getShelves(projectId);
            assert.strictEqual(shelves.length, 1);
            assert.strictEqual(shelves[0].name, 'Work in progress');
            assert.strictEqual(shelves[0].repo, root);
            assert.deepStrictEqual(shelves[0].files.map(f => [f.path, f.kind]).sort(),
                [['a.txt', 'modified'], ['b.txt', 'deleted'], ['dir/new file.txt', 'added'], ['img.png', 'added']]);
            const dir = path.join(forgeHome, 'projects', projectId, 'shelf', shelves[0].id);
            assert.ok(fs.existsSync(path.join(dir, 'shelf.json')) && fs.existsSync(path.join(dir, 'changes.patch')));

            const unshelved = await service.unshelve({ projectId, shelfId: shelves[0].id, removeApplied: true });
            assert.ok(unshelved.ok, unshelved.error);
            assert.strictEqual(readFile(root, 'a.txt'), 'a1\nshelved\na3\n');
            assert.ok(!fs.existsSync(path.join(root, 'b.txt')));
            assert.strictEqual(readFile(root, 'dir/new file.txt'), 'brand new\n');
            assert.deepStrictEqual(fs.readFileSync(path.join(root, 'img.png')), png);
            assert.deepStrictEqual(await service.getShelves(projectId), [], 'an emptied shelf is deleted');
            // Unshelved changes are local changes, not staged ones.
            assert.strictEqual(git(root, 'diff', '--cached', '--name-only').trim(), '');
        });

        it('shelves without rollback, unshelves a single file, renames and deletes', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\nA\na3\n');
            writeFile(root, 'dir/c.txt', 'C\n');
            await service.refresh(root);
            const result = await service.shelve({ projectId, repo: root, name: 'two files', paths: ['a.txt', 'dir/c.txt'], rollback: false });
            assert.ok(result.ok && result.shelf, result.error);
            assert.strictEqual(readFile(root, 'a.txt'), 'a1\nA\na3\n', 'no rollback');
            git(root, 'checkout', '--', '.');

            const id = result.shelf.id;
            const single = await service.unshelve({ projectId, shelfId: id, paths: ['dir/c.txt'], removeApplied: true });
            assert.ok(single.ok, single.error);
            assert.strictEqual(readFile(root, 'dir/c.txt'), 'C\n');
            assert.strictEqual(readFile(root, 'a.txt'), 'a1\na2\na3\n');
            let [shelf] = await service.getShelves(projectId);
            assert.deepStrictEqual(shelf.files.map(f => f.path), ['a.txt']);

            await service.renameShelf(projectId, id, 'renamed');
            [shelf] = await service.getShelves(projectId);
            assert.strictEqual(shelf.name, 'renamed');
            await service.deleteShelf(projectId, id);
            assert.deepStrictEqual(await service.getShelves(projectId), []);
            await assert.rejects(service.deleteShelf(projectId, '../escape'));
        });

        it('unshelves with a three-way merge when the file changed since, and reports conflicts', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\na2\na3 shelved\n');
            await service.refresh(root);
            const { shelf } = await service.shelve({ projectId, repo: root, name: 'x', paths: ['a.txt'], rollback: true });
            assert.ok(shelf);
            // A non-overlapping change: merges cleanly.
            writeFile(root, 'a.txt', 'a1 committed\na2\na3\n');
            commitAll(root, 'other change');
            const merged = await service.unshelve({ projectId, shelfId: shelf.id, removeApplied: false });
            assert.ok(merged.ok, merged.error);
            assert.strictEqual(readFile(root, 'a.txt'), 'a1 committed\na2\na3 shelved\n');
            assert.strictEqual(git(root, 'diff', '--cached', '--name-only').trim(), '', 'unstaged after --3way');

            // An overlapping change: conflict; the shelf keeps the file.
            git(root, 'checkout', '--', '.');
            writeFile(root, 'a.txt', 'a1 committed\na2\na3 conflicting\n');
            commitAll(root, 'conflicting change');
            const conflicted = await service.unshelve({ projectId, shelfId: shelf.id, removeApplied: true });
            assert.strictEqual(conflicted.ok, false);
            assert.strictEqual(conflicted.stopped, 'conflicts');
            assert.deepStrictEqual(conflicted.conflicts, ['a.txt']);
            assert.strictEqual((await service.getShelves(projectId))[0].files.length, 1);
        });

        it('gives the before / after contents of shelved files', async () => {
            const root = await repoWithFiles();
            writeFile(root, 'a.txt', 'a1\nafter\na3\n');
            writeFile(root, 'untracked.txt', 'new\n');
            fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
            await service.refresh(root);
            const { shelf } = await service.shelve({ projectId, repo: root, name: 'x', paths: ['a.txt', 'untracked.txt', 'bin.dat', 'b.txt'], rollback: true });
            assert.ok(shelf);
            assert.deepStrictEqual(shelf.files.map(f => f.path).sort(), ['a.txt', 'bin.dat', 'untracked.txt'], 'unchanged b.txt is not shelved');

            assert.deepStrictEqual(await service.getShelvedFile(projectId, shelf.id, 'a.txt'), { before: 'a1\na2\na3\n', after: 'a1\nafter\na3\n', binary: false });
            assert.deepStrictEqual(await service.getShelvedFile(projectId, shelf.id, 'untracked.txt'), { before: undefined, after: 'new\n', binary: false });
            assert.deepStrictEqual(await service.getShelvedFile(projectId, shelf.id, 'bin.dat'), { binary: true });
            await assert.rejects(service.getShelvedFile(projectId, shelf.id, 'missing.txt'));
        });

        it('refuses to shelve when nothing changed', async () => {
            const root = await repoWithFiles();
            const result = await service.shelve({ projectId, repo: root, name: 'x', paths: ['a.txt'], rollback: true });
            assert.strictEqual(result.ok, false);
            assert.deepStrictEqual(await service.getShelves(projectId), []);
        });
    });
});
