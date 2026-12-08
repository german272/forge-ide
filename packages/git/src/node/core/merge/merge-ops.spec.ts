import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { diff3Texts } from '../../../common/merge/diff3.js';
import { GitService } from '../git-service.js';
import { cleanupTemps, commitAll, git, initRepo, readFile, setupGitTestEnv, tempDir, writeFile } from '../test-git-env.js';
import { parseCatFileBatch } from './merge-ops.js';

/** Runs git expecting it to fail (merge / rebase stopping on conflicts). */
function gitFails(cwd: string, ...args: string[]): void {
    try {
        execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', GIT_EDITOR: 'true' } });
    } catch {
        return;
    }
    throw new Error(`git ${args.join(' ')} did not fail`);
}

const lines = (...values: string[]): string => values.map(v => `${v}\n`).join('');

/**
 * main and feature both change the same files:
 *   both.txt     modify / modify (overlapping, plus a non-conflicting change on each side)
 *   gone.txt     modified on main, deleted on feature
 *   new.txt      added on both with different content
 *   bin.dat      binary modify / modify
 */
function conflictedRepo(): string {
    const root = initRepo();
    writeFile(root, 'both.txt', lines('1', '2', '3', '4', '5', '6', '7'));
    writeFile(root, 'gone.txt', lines('keep me'));
    writeFile(root, 'bin.dat', 'bin\0base');
    commitAll(root, 'base');
    git(root, 'checkout', '-q', '-b', 'feature');
    writeFile(root, 'both.txt', lines('1', '2', '3', 'THEIRS', '5', '6', 'SEVEN'));
    fs.rmSync(path.join(root, 'gone.txt'));
    writeFile(root, 'new.txt', lines('theirs new'));
    writeFile(root, 'bin.dat', 'bin\0theirs');
    commitAll(root, 'feature change');
    git(root, 'checkout', '-q', 'main');
    writeFile(root, 'both.txt', lines('ONE', '2', '3', 'OURS', '5', '6', '7'));
    writeFile(root, 'gone.txt', lines('changed on main'));
    writeFile(root, 'new.txt', lines('ours new'));
    writeFile(root, 'bin.dat', 'bin\0ours');
    commitAll(root, 'main change');
    gitFails(root, 'merge', 'feature');
    return root;
}

describe('GitMergeOps (integration with real git)', function (): void {
    this.timeout(20_000);

    let service: GitService;

    before(() => setupGitTestEnv());
    beforeEach(() => {
        service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
    });
    afterEach(() => service.dispose());
    after(() => cleanupTemps());

    it('lists merge conflicts with side states, binary flags and labels', async () => {
        const root = conflictedRepo();
        await service.openProject(root);
        const conflicts = await service.getConflicts(root);
        assert.strictEqual(conflicts.operation, 'merge');
        assert.strictEqual(conflicts.oursLabel, 'main');
        assert.strictEqual(conflicts.theirsLabel, 'feature');
        const byPath = new Map(conflicts.files.map(f => [f.path, f]));
        assert.deepStrictEqual([...byPath.keys()].sort(), ['bin.dat', 'both.txt', 'gone.txt', 'new.txt']);
        assert.deepStrictEqual(byPath.get('both.txt'), { path: 'both.txt', ours: 'modified', theirs: 'modified', binary: false });
        assert.deepStrictEqual(byPath.get('gone.txt'), { path: 'gone.txt', ours: 'modified', theirs: 'deleted', binary: false });
        assert.deepStrictEqual(byPath.get('new.txt'), { path: 'new.txt', ours: 'added', theirs: 'added', binary: false });
        assert.strictEqual(byPath.get('bin.dat')?.binary, true);
    });

    it('builds the merge model from the index stages', async () => {
        const root = conflictedRepo();
        await service.openProject(root);
        const model = await service.getMergeModel(root, 'both.txt');
        assert.strictEqual(model.base, lines('1', '2', '3', '4', '5', '6', '7'));
        assert.strictEqual(model.ours, lines('ONE', '2', '3', 'OURS', '5', '6', '7'));
        assert.strictEqual(model.theirs, lines('1', '2', '3', 'THEIRS', '5', '6', 'SEVEN'));
        assert.strictEqual(model.binary, false);
        assert.strictEqual(model.eol, '\n');
        assert.strictEqual(model.oursLabel, 'main');
        assert.deepStrictEqual(model.chunks.map(c => c.kind), ['ours', 'unchanged', 'conflict', 'unchanged', 'theirs']);
        assert.deepStrictEqual(model.chunks, diff3Texts(model.base, model.ours, model.theirs));

        const added = await service.getMergeModel(root, 'new.txt');
        assert.strictEqual(added.base, undefined);
        assert.deepStrictEqual(added.chunks.map(c => c.kind), ['conflict']);
        const deleted = await service.getMergeModel(root, 'gone.txt');
        assert.strictEqual(deleted.theirs, undefined);
        assert.strictEqual(deleted.ours, lines('changed on main'));
        const binary = await service.getMergeModel(root, 'bin.dat');
        assert.strictEqual(binary.binary, true);
        assert.deepStrictEqual(binary.chunks, []);
        await assert.rejects(service.getMergeModel(root, 'missing.txt'), /not in conflict/);
    });

    it('accepts yours and theirs, deletions included, and marks files resolved', async () => {
        const root = conflictedRepo();
        await service.openProject(root);
        const theirs = await service.acceptConflictSide(root, ['both.txt', 'gone.txt'], 'theirs');
        assert.ok(theirs.ok, theirs.error);
        assert.strictEqual(readFile(root, 'both.txt'), lines('1', '2', '3', 'THEIRS', '5', '6', 'SEVEN'));
        assert.ok(!fs.existsSync(path.join(root, 'gone.txt')), 'theirs deleted it');
        const ours = await service.acceptConflictSide(root, ['new.txt', 'bin.dat'], 'ours');
        assert.ok(ours.ok, ours.error);
        assert.strictEqual(readFile(root, 'new.txt'), lines('ours new'));
        assert.strictEqual(fs.readFileSync(path.join(root, 'bin.dat'), 'latin1'), 'bin\0ours');
        assert.deepStrictEqual((await service.getConflicts(root)).files, []);
        assert.strictEqual(git(root, 'diff', '--name-only', '--diff-filter=U').trim(), '');
        assert.strictEqual(git(root, 'status', '--porcelain', '--', 'gone.txt').trim(), 'D  gone.txt');
        const again = await service.acceptConflictSide(root, ['both.txt'], 'ours');
        assert.ok(!again.ok && /Not in conflict/.test(again.error ?? ''));
    });

    it('accepting the side that kept a deleted file restores it', async () => {
        const root = conflictedRepo();
        await service.openProject(root);
        const result = await service.acceptConflictSide(root, ['gone.txt'], 'ours');
        assert.ok(result.ok, result.error);
        assert.strictEqual(readFile(root, 'gone.txt'), lines('changed on main'));
        assert.strictEqual(git(root, 'status', '--porcelain', '--', 'gone.txt').trim(), '');
    });

    it('resolves with the merged text, or as deleted', async () => {
        const root = conflictedRepo();
        await service.openProject(root);
        const merged = lines('ONE', '2', '3', 'OURS', '5', '6', 'SEVEN');
        const result = await service.resolveConflict(root, 'both.txt', merged);
        assert.ok(result.ok, result.error);
        assert.strictEqual(readFile(root, 'both.txt'), merged);
        assert.strictEqual(git(root, 'show', ':both.txt'), merged);
        fs.rmSync(path.join(root, 'gone.txt'));
        const removed = await service.resolveConflict(root, 'gone.txt', undefined);
        assert.ok(removed.ok, removed.error);
        // Unchanged text: just marked resolved.
        const kept = await service.resolveConflict(root, 'new.txt', undefined);
        assert.ok(kept.ok, kept.error);
        const left = (await service.getConflicts(root)).files.map(f => f.path);
        assert.deepStrictEqual(left, ['bin.dat']);
        await service.acceptConflictSide(root, ['bin.dat'], 'theirs');
        git(root, 'commit', '-q', '--no-edit');
        assert.strictEqual(git(root, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length, 3, 'a merge commit');
    });

    it('labels a rebase: ours = the upstream, theirs = the commit being applied', async () => {
        const root = initRepo();
        writeFile(root, 'f.txt', lines('base'));
        commitAll(root, 'base');
        git(root, 'checkout', '-q', '-b', 'topic');
        writeFile(root, 'f.txt', lines('topic'));
        commitAll(root, 'Topic change');
        git(root, 'checkout', '-q', 'main');
        writeFile(root, 'f.txt', lines('main'));
        commitAll(root, 'Main change');
        git(root, 'checkout', '-q', 'topic');
        gitFails(root, 'rebase', 'main');
        await service.openProject(root);
        const conflicts = await service.getConflicts(root);
        assert.strictEqual(conflicts.operation, 'rebase');
        assert.strictEqual(conflicts.oursLabel, 'main');
        assert.match(conflicts.theirsLabel, /^topic: [0-9a-f]{7,} Topic change$/);
        const model = await service.getMergeModel(root, 'f.txt');
        assert.strictEqual(model.ours, lines('main'));
        assert.strictEqual(model.theirs, lines('topic'));
    });

    it('labels a cherry-pick with the picked commit', async () => {
        const root = initRepo();
        writeFile(root, 'f.txt', lines('base'));
        commitAll(root, 'base');
        git(root, 'checkout', '-q', '-b', 'other');
        writeFile(root, 'f.txt', lines('other'));
        commitAll(root, 'Picked one');
        git(root, 'checkout', '-q', 'main');
        writeFile(root, 'f.txt', lines('main'));
        commitAll(root, 'main');
        gitFails(root, 'cherry-pick', 'other');
        await service.openProject(root);
        const conflicts = await service.getConflicts(root);
        assert.strictEqual(conflicts.operation, 'cherry-pick');
        assert.strictEqual(conflicts.oursLabel, 'main');
        assert.match(conflicts.theirsLabel, /^[0-9a-f]{7,} Picked one$/);
    });

    it('parses cat-file --batch output', () => {
        const output = Buffer.concat([
            Buffer.from('aaa blob 3\nabc\n'), Buffer.from('bbb missing\n'), Buffer.from('ccc blob 4\nx\0y\n\n')
        ]);
        const objects = parseCatFileBatch(output);
        assert.deepStrictEqual(objects.map(o => o?.toString('latin1')), ['abc', undefined, 'x\0y\n']);
    });
});
