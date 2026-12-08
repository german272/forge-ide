import * as assert from 'assert';
import { execFile } from 'child_process';
import * as path from 'path';
import { cleanupTemps, git, initRepo, tempDir, writeFile } from '../../node/core/test-git-env.js';
import type { GitChange } from '../git-protocol.js';
import { FacadeGitError, FacadeRepository, GitFacadeApi } from './facade-api.js';
import type { FacadeEmitter, FacadeGitResult, FacadeHost } from './facade-api.js';
import type { FacadeRepositoryDto, FacadeSnapshot, FacadeWriteRequest, FacadeWriteResult } from './facade-protocol.js';
import { GitFacadeCommands } from './facade-protocol.js';
import type { FacadeUri, Repository } from './git-api.js';
import { RefType, Status } from './git-api.js';

class FakeUri implements FacadeUri {
    constructor(readonly scheme: string, readonly path: string, readonly query = '') { }
    get fsPath(): string {
        return this.path;
    }
    with(change: { scheme?: string; path?: string; query?: string }): FacadeUri {
        return new FakeUri(change.scheme ?? this.scheme, change.path ?? this.path, change.query ?? this.query);
    }
    toString(): string {
        return `${this.scheme}://${this.path}${this.query ? `?${this.query}` : ''}`;
    }
}

function fileUri(fsPath: string): FacadeUri {
    return new FakeUri('file', fsPath);
}

function emitter<T>(): FacadeEmitter<T> {
    const listeners = new Set<(value: T) => unknown>();
    return {
        event: listener => {
            listeners.add(listener);
            return { dispose: () => listeners.delete(listener) };
        },
        fire: value => [...listeners].forEach(listener => listener(value)),
        dispose: () => listeners.clear()
    };
}

function runGit(cwd: string, args: readonly string[], options?: { readonly input?: string }): Promise<FacadeGitResult> {
    return new Promise((resolve, reject) => {
        const child = execFile('git', [...args], { cwd, encoding: 'buffer', env: { ...process.env, LC_ALL: 'C' } }, (error, stdout, stderr) => {
            if (error && typeof error.code !== 'number') {
                reject(error);
                return;
            }
            resolve({ code: error ? Number(error.code) : 0, stdout: new Uint8Array(stdout), stderr: stderr.toString('utf8') });
        });
        child.stdin?.end(options?.input);
    });
}

type Handler = (...args: unknown[]) => unknown;

function createHost(handlers: Record<string, Handler>): FacadeHost {
    return {
        gitPath: '/usr/bin/git',
        fileUri,
        createEmitter: emitter,
        executeCommand: async <T>(id: string, ...args: unknown[]): Promise<T | undefined> => {
            const handler = handlers[id];
            if (!handler) {
                throw new Error(`command '${id}' not found`);
            }
            return await handler(...args) as T;
        },
        runGit
    };
}

function change(changePath: string, xy: string, kind: GitChange['kind']): GitChange {
    return { path: changePath, xy, kind, staged: xy.charAt(0) !== '.' && xy.charAt(0) !== '?', unstaged: xy.charAt(1) !== '.' };
}

describe('vscode.git facade API', function () {
    this.timeout(20_000);

    let root: string;
    let remote: string;
    let headOid: string;
    let dto: FacadeRepositoryDto;

    before(() => {
        remote = tempDir();
        root = initRepo();
        git(remote, 'init', '-q', '--bare');
        writeFile(root, 'a.ts', 'export const a = 1;\n');
        writeFile(root, '.gitignore', 'dist/\n');
        git(root, 'add', '-A');
        git(root, 'commit', '-q', '-m', 'initial');
        git(root, 'remote', 'add', 'origin', remote);
        git(root, 'push', '-q', '-u', 'origin', 'main');
        git(root, 'tag', '-a', 'v1', '-m', 'release 1');
        writeFile(root, 'a.ts', 'export const a = 2;\n');
        writeFile(root, 'b.ts', 'export const b = 1;\n');
        git(root, 'add', 'b.ts');
        writeFile(root, 'c.ts', 'untracked\n');
        headOid = git(root, 'rev-parse', 'HEAD').trim();
        dto = {
            root, kind: 'main',
            branch: { head: 'main', oid: headOid, detached: false, upstream: 'origin/main', ahead: 0, behind: 0 },
            changes: [change('a.ts', '.M', 'modified'), change('b.ts', 'A.', 'added'), change('c.ts', '??', 'untracked')],
            remotes: [{ name: 'origin', fetchUrl: remote, pushUrl: remote }],
            refsVersion: 0,
            generation: 1
        };
    });

    after(() => cleanupTemps());

    async function initialized(handlers: Record<string, Handler> = {}): Promise<{ api: GitFacadeApi; repo: FacadeRepository; requests: FacadeWriteRequest[] }> {
        const requests: FacadeWriteRequest[] = [];
        const api = new GitFacadeApi(createHost({
            [GitFacadeCommands.GET_STATE]: (): FacadeSnapshot => ({ roots: [root], repositories: [dto] }),
            [GitFacadeCommands.WRITE]: (request: unknown): FacadeWriteResult => {
                requests.push(request as FacadeWriteRequest);
                return { ok: true };
            },
            ...handlers
        }));
        await api.initialize();
        const repo = api.facadeRepositories[0];
        assert.ok(repo);
        return { api, repo, requests };
    }

    it('initializes from the frontend state: repositories, HEAD with upstream, change groups', async () => {
        const api = new GitFacadeApi(createHost({ [GitFacadeCommands.GET_STATE]: () => ({ roots: [root], repositories: [dto] }) }));
        const states: string[] = [];
        const opened: Repository[] = [];
        api.onDidChangeState(state => states.push(state));
        api.onDidOpenRepository(repo => opened.push(repo));
        assert.strictEqual(api.state, 'uninitialized');
        await api.initialize();
        assert.strictEqual(api.state, 'initialized');
        assert.deepStrictEqual(states, ['initialized']);
        assert.strictEqual(api.git.path, '/usr/bin/git');
        assert.strictEqual(api.repositories.length, 1);
        assert.strictEqual(opened[0], api.repositories[0]);
        const repo = api.repositories[0]!;
        assert.strictEqual(repo.rootUri.fsPath, root);
        assert.deepStrictEqual(repo.state.HEAD, {
            type: RefType.Head, name: 'main', commit: headOid, ahead: 0, behind: 0, upstream: { remote: 'origin', name: 'main' }
        });
        assert.deepStrictEqual(repo.state.indexChanges.map(c => [c.uri.fsPath, c.status]), [[path.join(root, 'b.ts'), Status.INDEX_ADDED]]);
        assert.deepStrictEqual(repo.state.workingTreeChanges.map(c => [c.uri.fsPath, c.status]),
            [[path.join(root, 'a.ts'), Status.MODIFIED], [path.join(root, 'c.ts'), Status.UNTRACKED]]);
        assert.strictEqual(repo.state.workingTreeChanges[0]!.originalUri.fsPath, path.join(root, 'a.ts'));
        assert.strictEqual(repo.state.workingTreeChanges[0]!.renameUri, undefined);
        assert.deepStrictEqual(repo.state.untrackedChanges, []);
        assert.deepStrictEqual(repo.state.mergeChanges, []);
        assert.deepStrictEqual(repo.state.remotes, [{ name: 'origin', fetchUrl: remote, pushUrl: remote, isReadOnly: false }]);
        assert.strictEqual(repo.ui.selected, true);
        assert.strictEqual(repo.inputBox.value, '');
        repo.inputBox.value = 'draft';
        assert.strictEqual(repo.inputBox.value, 'draft');
        assert.match(api.describe(), /^1 repository: .* \[main, 3 changes\]$/);
    });

    it('opens and closes repositories on snapshots and finds the repository of a file', async () => {
        const { api } = await initialized();
        const nestedRoot = path.join(root, 'nested');
        const events: string[] = [];
        api.onDidOpenRepository(repo => events.push(`open ${repo.rootUri.fsPath}`));
        api.onDidCloseRepository(repo => events.push(`close ${repo.rootUri.fsPath}`));
        api.applySnapshot({ roots: [root, nestedRoot], repositories: [{ ...dto, root: nestedRoot, kind: 'submodule', changes: [] }] });
        assert.deepStrictEqual(events, [`open ${nestedRoot}`]);
        assert.deepStrictEqual(api.repositories[0]!.state.submodules, [{ name: 'nested', path: 'nested', url: '' }]);
        assert.strictEqual(api.getRepository(fileUri(path.join(nestedRoot, 'x.ts')))?.rootUri.fsPath, nestedRoot);
        assert.strictEqual(api.getRepository(fileUri(path.join(root, 'a.ts')))?.rootUri.fsPath, root);
        assert.strictEqual(api.getRepository(api.toGitUri(fileUri(path.join(root, 'a.ts')), 'HEAD'))?.rootUri.fsPath, root);
        assert.strictEqual(api.getRepository(fileUri('/somewhere/else.ts')), null);
        assert.strictEqual(api.getRepository(new FakeUri('untitled', '/x')), null);
        assert.strictEqual(await api.openRepository(fileUri(nestedRoot)), api.repositories[1]);
        assert.strictEqual(await api.openRepository(fileUri('/nowhere')), null);
        api.applySnapshot({ roots: [root], repositories: [] });
        assert.deepStrictEqual(events, [`open ${nestedRoot}`, `close ${nestedRoot}`]);
        assert.strictEqual(api.repositories.length, 1);
        assert.strictEqual((await api.getRepositoryRoot(fileUri(path.join(root, 'a.ts'))))?.fsPath, root);
    });

    it('fires state, commit and checkout events on updates', async () => {
        const { api, repo } = await initialized();
        const events: string[] = [];
        repo.state.onDidChange(() => events.push('change'));
        repo.onDidCommit(() => events.push('commit'));
        repo.onDidCheckout(() => events.push('checkout'));
        const branch = dto.branch!;
        api.applySnapshot({ roots: [root], repositories: [{ ...dto, generation: 2, branch: { ...branch, oid: 'f'.repeat(40) } }] });
        api.applySnapshot({ roots: [root], repositories: [{ ...dto, generation: 3, branch: { ...branch, head: 'topic' } }] });
        api.applySnapshot({ roots: [root], repositories: [{ ...dto, generation: 4, branch: { ...branch, head: 'topic' }, changes: [] }] });
        assert.deepStrictEqual(events, ['commit', 'change', 'checkout', 'change', 'change']);
        assert.deepStrictEqual(repo.state.workingTreeChanges, []);
        api.applySnapshot({ roots: [root], repositories: [{ ...dto, branch: { head: undefined, oid: headOid, detached: true, ahead: 0, behind: 0 } }] });
        assert.deepStrictEqual(repo.state.HEAD, { type: RefType.Head, commit: headOid });
    });

    it('serves git: URIs from revisions and the index', async () => {
        const { api } = await initialized();
        const a = fileUri(path.join(root, 'a.ts'));
        const headUri = api.toGitUri(a, 'HEAD');
        assert.strictEqual(headUri.scheme, 'git');
        assert.strictEqual(headUri.path, a.path);
        assert.deepStrictEqual(JSON.parse(headUri.query), { path: a.fsPath, ref: 'HEAD' });
        const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
        assert.strictEqual(decode(await api.readGitUri(headUri)), 'export const a = 1;\n');
        assert.strictEqual(decode(await api.readGitUri(api.toGitUri(fileUri(path.join(root, 'b.ts')), '~'))), 'export const b = 1;\n');
        assert.strictEqual((await api.readGitUri(api.toGitUri(fileUri(path.join(root, 'b.ts')), 'HEAD'))).length, 0);
        assert.strictEqual((await api.readGitUri(new FakeUri('git', '/x', 'garbage'))).length, 0);
        assert.strictEqual(await api.gitUriSize(headUri), 'export const a = 1;\n'.length);
    });

    it('reads with git: show, buffer, commits, log, refs, branches, diffs, config, ignores, objects, blame', async () => {
        const { repo } = await initialized();
        const a = path.join(root, 'a.ts');
        assert.strictEqual(await repo.show('HEAD', a), 'export const a = 1;\n');
        assert.strictEqual(await repo.show('', 'b.ts'), 'export const b = 1;\n');
        assert.strictEqual(new TextDecoder().decode(await repo.buffer('HEAD', 'a.ts')), 'export const a = 1;\n');
        await assert.rejects(repo.show('HEAD', 'b.ts'), FacadeGitError);
        await assert.rejects(repo.show('HEAD', '/outside/file.ts'), /outside the repository/);

        const commit = await repo.getCommit('HEAD');
        assert.strictEqual(commit.hash, headOid);
        assert.strictEqual(commit.message, 'initial');
        assert.strictEqual(commit.authorName, 'Forge Test');
        assert.deepStrictEqual(commit.parents, []);
        assert.ok(commit.authorDate instanceof Date);
        await assert.rejects(repo.getCommit('no-such-ref'));
        const log = await repo.log({ maxEntries: 5, path: a, shortStats: true });
        assert.deepStrictEqual(log.map(c => c.hash), [headOid]);
        assert.deepStrictEqual(log[0]!.shortStat, { files: 1, insertions: 1, deletions: 0 });

        const refs = await repo.getRefs({});
        assert.deepStrictEqual(refs.map(r => `${r.type}:${r.name}`), [`${RefType.Head}:main`, `${RefType.RemoteHead}:origin/main`, `${RefType.Tag}:v1`]);
        assert.strictEqual(refs[2]!.commit, headOid, 'annotated tags point to their commit');
        assert.deepStrictEqual(await repo.getBranch('main'), {
            type: RefType.Head, name: 'main', commit: headOid, upstream: { remote: 'origin', name: 'main' }, ahead: 0, behind: 0
        });
        assert.strictEqual((await repo.getBranch('origin/main')).type, RefType.RemoteHead);
        assert.strictEqual((await repo.getBranch('HEAD')).name, 'main');
        await assert.rejects(repo.getBranch('missing'), /No such branch/);
        assert.deepStrictEqual((await repo.getBranches({ remote: true })).map(r => r.name), ['main', 'origin/main']);
        assert.strictEqual((await repo.getBranchBase('main'))?.name, 'origin/main');
        assert.strictEqual(await repo.getMergeBase('main', 'origin/main'), headOid);
        assert.strictEqual(await repo.getMergeBase('main', 'nothing'), undefined);

        assert.deepStrictEqual((await repo.diffWithHEAD()).map(c => [path.basename(c.uri.fsPath), c.status]), [['a.ts', Status.MODIFIED]]);
        assert.match(await repo.diffWithHEAD(a), /\+export const a = 2;/);
        assert.deepStrictEqual((await repo.diffIndexWithHEAD()).map(c => [path.basename(c.uri.fsPath), c.status]), [['b.ts', Status.INDEX_ADDED]]);
        assert.deepStrictEqual((await repo.diffWith('HEAD')).map(c => path.basename(c.uri.fsPath)), ['a.ts', 'b.ts']);
        assert.deepStrictEqual(await repo.diffBetween('HEAD', 'origin/main'), []);
        assert.deepStrictEqual(await repo.diffWith('no-such-ref'), []);
        assert.match(await repo.diff(true), /b\.ts/);

        await repo.setConfig('forge.test', 'yes');
        assert.strictEqual(await repo.getConfig('forge.test'), 'yes');
        assert.ok((await repo.getConfigs()).some(entry => entry.key === 'forge.test' && entry.value === 'yes'));
        await repo.unsetConfig('forge.test');
        await assert.rejects(repo.getConfig('forge.test'));

        assert.deepStrictEqual([...await repo.checkIgnore(['dist/x.js', 'a.ts'])], ['dist/x.js']);
        const details = await repo.getObjectDetails('HEAD', a);
        assert.strictEqual(details.size, 'export const a = 1;\n'.length);
        assert.strictEqual((await repo.getObjectDetails('', 'b.ts')).size, 'export const b = 1;\n'.length);
        assert.deepStrictEqual(await repo.detectObjectType(details.object), { mimetype: 'text/plain' });
        assert.match(await repo.blame('.gitignore'), /Forge Test/);
        assert.match(await repo.hashObject('hello\n'), /^[0-9a-f]{40}$/);
    });

    it('loads refs lazily for state.refs and announces them', async () => {
        const { repo } = await initialized();
        const changed = new Promise<void>(resolve => repo.state.onDidChange(() => resolve()));
        assert.strictEqual(repo.state.refs.length, 0);
        await changed;
        assert.deepStrictEqual(repo.state.refs.map(r => r.name), ['main', 'origin/main', 'v1']);
    });

    it('sends writes to the frontend and applies the state it answers', async () => {
        const branch = dto.branch!;
        const answered: FacadeRepositoryDto = { ...dto, generation: 5, branch: { ...branch, oid: 'e'.repeat(40) }, changes: [] };
        const requests: FacadeWriteRequest[] = [];
        const { repo } = await initialized({
            [GitFacadeCommands.WRITE]: (request: unknown): FacadeWriteResult => {
                const write = request as FacadeWriteRequest;
                requests.push(write);
                return write.op === 'merge' ? { ok: false, error: 'CONFLICT (content)', state: dto } : { ok: true, state: answered };
            }
        });
        const commits: number[] = [];
        repo.onDidCommit(() => commits.push(1));
        await repo.commit('message', { all: true, noVerify: true });
        assert.deepStrictEqual(requests[0], { op: 'commit', repo: root, message: 'message', all: true, noVerify: true });
        assert.strictEqual(repo.state.HEAD?.commit, 'e'.repeat(40));
        assert.deepStrictEqual(repo.state.workingTreeChanges, []);
        assert.deepStrictEqual(commits, [1]);

        await repo.add([path.join(root, 'c.ts'), 'd.ts']);
        await repo.clean([path.join(root, 'a.ts')]);
        await repo.push('origin', 'main', true, 1);
        await repo.push();
        await repo.fetch({ remote: 'origin' });
        await repo.pull();
        await repo.checkout('topic');
        await repo.createBranch('topic', true, 'HEAD~1');
        await repo.deleteBranch('topic');
        await repo.tag('v2', 'release 2');
        await repo.createStash({ message: 'wip', includeUntracked: true });
        await repo.popStash(1);
        await repo.applyStash();
        await repo.dropStash(2);
        await repo.status();
        await repo.rebase('main');
        await repo.mergeAbort();
        assert.deepStrictEqual(requests.slice(1), [
            { op: 'add', repo: root, paths: ['c.ts', 'd.ts'] },
            { op: 'clean', repo: root, paths: ['a.ts'] },
            { op: 'push', repo: root, remote: 'origin', branch: 'main', setUpstream: true, force: true },
            { op: 'push', repo: root, force: false },
            { op: 'fetch', repo: root },
            { op: 'pull', repo: root },
            { op: 'checkout', repo: root, ref: 'topic' },
            { op: 'createBranch', repo: root, name: 'topic', checkout: true, ref: 'HEAD~1' },
            { op: 'deleteBranch', repo: root, name: 'topic', force: false },
            { op: 'tag', repo: root, name: 'v2', ref: 'HEAD', message: 'release 2' },
            { op: 'stash', repo: root, includeUntracked: true, message: 'wip' },
            { op: 'unstash', repo: root, index: 1, pop: true },
            { op: 'unstash', repo: root, index: 0, pop: false },
            { op: 'dropStash', repo: root, index: 2 },
            { op: 'status', repo: root },
            { op: 'rebase', repo: root, onto: 'main' },
            { op: 'mergeAbort', repo: root }
        ]);

        await assert.rejects(repo.merge('topic'), (error: unknown) => error instanceof FacadeGitError && error.message === 'CONFLICT (content)');
        assert.strictEqual(repo.state.workingTreeChanges.length, 2, 'the state of a failed write is applied too');
    });

    it('stays usable when the frontend does not answer', async () => {
        const api = new GitFacadeApi(createHost({}));
        const original = console.error;
        console.error = () => undefined;
        try {
            await api.initialize();
        } finally {
            console.error = original;
        }
        assert.strictEqual(api.state, 'initialized');
        assert.deepStrictEqual(api.repositories, []);
        assert.strictEqual(api.describe(), '0 repositories');
        assert.ok(api.registerCredentialsProvider());
    });
});
