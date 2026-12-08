import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import type { GitRepository } from '../../common/git-protocol.js';
import { GitService } from './git-service.js';
import { cleanupTemps, commitAll, git, initRepo, readFile, setupGitTestEnv, tempDir, waitFor, writeFile } from './test-git-env.js';

/** Coordinator-owned GitService changes of stage 6: Local History hook, `git init` rediscovery, pull --autostash. */
describe('GitService stage 6 wiring (integration with real git)', function (): void {
    this.timeout(20_000);

    before(() => setupGitTestEnv());
    after(() => cleanupTemps());

    it('snapshots the changed files before checkout, and a failing or slow hook never blocks the operation', async () => {
        const root = initRepo();
        writeFile(root, 'a.txt', 'a\n');
        writeFile(root, 'gone.txt', 'gone\n');
        commitAll(root, 'init');
        git(root, 'branch', 'other');
        writeFile(root, 'a.txt', 'changed\n');
        writeFile(root, 'new.txt', 'new\n');
        fs.rmSync(path.join(root, 'gone.txt'));

        const calls: { files: readonly string[]; label: string }[] = [];
        const service = new GitService({
            forgeHome: tempDir('forge-home-'), watch: false,
            beforeOperation: async (files, label) => {
                calls.push({ files: [...files].sort(), label });
                throw new Error('local history is broken');
            }
        });
        try {
            await service.openProject(root);
            await service.getStatus(root);
            const result = await service.checkout({ repo: root, ref: 'other' });
            assert.ok(result.ok, result.error);
            assert.deepStrictEqual(calls, [{ files: [path.join(root, 'a.txt'), path.join(root, 'new.txt')], label: 'Before Checkout' }]);
        } finally {
            service.dispose();
        }
    });

    it('notices `git init` in a project that had no repository', async () => {
        const root = tempDir();
        const service = new GitService({ forgeHome: tempDir('forge-home-') });
        const events: (readonly GitRepository[])[] = [];
        service.onDidChangeRepositories.on(event => events.push(event.repositories));
        try {
            assert.deepStrictEqual(await service.openProject(root), []);
            git(root, 'init', '-q');
            await waitFor(() => events.length > 0, 8000, 'repositories after git init');
            assert.deepStrictEqual(events[0].map(r => r.root), [root]);
            assert.ok(service.isOpen(root));
            assert.deepStrictEqual(service.repositoriesOf(root).map(r => r.root), [root]);
        } finally {
            service.dispose();
        }
    });

    it('pull keeps local changes (auto-stash)', async () => {
        const remote = tempDir();
        git(remote, 'init', '-q', '--bare');
        const one = initRepo();
        writeFile(one, 'a.txt', '1\n2\n3\n');
        writeFile(one, 'b.txt', 'b\n');
        commitAll(one, 'init');
        git(one, 'remote', 'add', 'origin', remote);
        git(one, 'push', '-q', '-u', 'origin', 'main');
        const two = tempDir();
        git(two, 'clone', '-q', remote, '.');
        writeFile(one, 'b.txt', 'b changed remotely\n');
        commitAll(one, 'remote change');
        git(one, 'push', '-q');
        writeFile(two, 'a.txt', '1\n2\n3 local\n');

        const service = new GitService({ forgeHome: tempDir('forge-home-'), watch: false });
        try {
            await service.openProject(two);
            const result = await service.pull({ repo: two, mode: 'merge' });
            assert.ok(result.ok, result.error);
            assert.strictEqual(readFile(two, 'b.txt'), 'b changed remotely\n');
            assert.strictEqual(readFile(two, 'a.txt'), '1\n2\n3 local\n');
        } finally {
            service.dispose();
        }
    });
});
