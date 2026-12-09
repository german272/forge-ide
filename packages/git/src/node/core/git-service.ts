import * as fs from 'fs';
import * as path from 'path';
import type {
    GitAskpassRequest, GitBranches, GitChange, GitChangelistsData, GitCheckoutRequest, GitCommitFile, GitCommitRequest, GitCommitResult,
    GitConsoleEntry, GitConsoleSnapshotItem, GitConsoleUpdate, GitFetchInfo, GitFileDiff, GitLineChangesRequest, GitLineChangesResult,
    GitOperationResult, GitOutgoing, GitOutgoingRequest, GitPullRequest, GitPushRequest, GitRemote, GitRepository, GitSettings, GitStatus
} from '../../common/git-protocol.js';
import type {
    GitAuthor, GitBlame, GitBlameRequest, GitCommitDetails, GitConflicts, GitContainingRefs, GitFileHistoryPage, GitFileHistoryRequest,
    GitInteractiveRebaseRequest, GitLogPage, GitLogRequest, GitMergeModel, GitRebasePlan, GitResetMode, GitShelf, GitShelvedFileContent,
    GitShelveRequest, GitStashEntry, GitStashRequest, GitStoppedResult, GitUnshelveRequest, GitUnstashRequest
} from '../../common/git-advanced-protocol.js';
import { isPathInside } from '../../common/status-parser.js';
import { AskpassServer, isSecretPrompt } from './askpass.js';
import { ChangelistStore } from './changelist-store.js';
import { CommitRunner } from './commit-runner.js';
import { GitConsoleLog } from './console-log.js';
import { GitContent, resolveInRepo } from './content.js';
import { discoverRepositories } from './discovery.js';
import { Emitter } from './emitter.js';
import { FetchScheduler, FetchSchedulerOptions } from './fetch-scheduler.js';
import { AskpassFactory, GitOperations } from './operations.js';
import { GitRepositoryHandle, WATCH_DEBOUNCE_MS } from './repository.js';
import { GitBlameOps } from './blame/blame-ops.js';
import { GitLogOps } from './log/log-ops.js';
import { GitMergeOps } from './merge/merge-ops.js';
import { GitRewriteOps } from './rewrite/rewrite-ops.js';
import { GitShelfStore, ShelfRepository } from './stash/shelf-store.js';
import { GitStashOps } from './stash/stash-ops.js';

/** Snapshot of files before an operation that rewrites the working tree (Local History, stage 6). */
export type BeforeOperationHook = (files: readonly string[], label: string) => Promise<void>;
/** A slow Local History never delays a git operation longer than this. */
export const BEFORE_OPERATION_TIMEOUT_MS = 2000;

/** Asks the frontend that started an operation for credentials; undefined = cancelled. */
export type GitPrompter = (request: Omit<GitAskpassRequest, 'id'>) => Promise<string | undefined>;

export interface GitServiceOptions {
    /** `~/.forge` replacement (default: FORGE_HOME or ~/.forge). */
    readonly forgeHome?: string;
    readonly fetch?: FetchSchedulerOptions;
    readonly watchDebounceMs?: number;
    /** Executable the askpass script runs (default: process.execPath, Electron runs it as node). */
    readonly askpassNode?: string;
    /** Don't watch the file system (some tests). */
    readonly watch?: boolean;
    /** Local History snapshot of the changed files before checkout, merge, rebase, pull, reset, stash, … */
    readonly beforeOperation?: BeforeOperationHook;
}

interface RepoEntry {
    readonly repo: GitRepository;
    readonly handle: GitRepositoryHandle;
    readonly content: GitContent;
    readonly commits: CommitRunner;
    readonly ops: GitOperations;
    readonly log: GitLogOps;
    readonly rewrite: GitRewriteOps;
    readonly merge: GitMergeOps;
    readonly stash: GitStashOps;
    readonly blame: GitBlameOps;
    refCount: number;
    lastFetchAt?: number;
    fetchRunning: boolean;
}

interface ProjectEntry {
    refCount: number;
    /** Its repositories were acquired (not when it was closed before discovery finished). */
    acquired: boolean;
    ready: Promise<GitRepository[]>;
    repositories: GitRepository[];
}

/**
 * The backend's Git: a registry of open repositories (ref-counted across projects and frontends) and every
 * operation on them. Theia-free; GitServerImpl adapts it per RPC connection.
 */
export class GitService {

    readonly console = new GitConsoleLog();
    readonly onDidChangeStatus = new Emitter<GitStatus>();
    readonly onDidChangeRepositories = new Emitter<{ readonly projectRoot: string; readonly repositories: readonly GitRepository[] }>();
    readonly onDidChangeFetchInfo = new Emitter<GitFetchInfo>();
    readonly onDidChangeRefs = new Emitter<string>();
    readonly onConsoleEntry: Emitter<GitConsoleEntry> = this.console.onEntry;
    readonly onConsoleUpdate: Emitter<GitConsoleUpdate> = this.console.onUpdate;

    protected readonly repos = new Map<string, RepoEntry>();
    protected readonly projects = new Map<string, ProjectEntry>();
    protected readonly askpass: AskpassServer;
    protected readonly fetchScheduler: FetchScheduler;
    protected readonly changelists: ChangelistStore;
    protected readonly shelf: GitShelfStore;
    /** Projects without a repository, watched for a `.git` appearing (`git init` in the terminal). */
    protected readonly initWatchers = new Map<string, fs.FSWatcher>();
    protected disposed = false;

    constructor(protected readonly options: GitServiceOptions = {}) {
        this.askpass = new AskpassServer(options.askpassNode);
        this.fetchScheduler = new FetchScheduler(repo => this.backgroundFetch(repo), options.fetch);
        this.changelists = new ChangelistStore(options.forgeHome);
        this.shelf = new GitShelfStore(options.forgeHome);
    }

    // -----------------------------------------------------------------------------------------------------
    // Projects and repositories

    static normalizeRoot(root: string): string {
        const resolved = path.resolve(root);
        return resolved.length > 1 && resolved.endsWith(path.sep) ? resolved.substring(0, resolved.length - 1) : resolved;
    }

    async openProject(projectRoot: string): Promise<GitRepository[]> {
        const key = GitService.normalizeRoot(projectRoot);
        const existing = this.projects.get(key);
        if (existing) {
            existing.refCount++;
            return [...await existing.ready];
        }
        const entry: ProjectEntry = { refCount: 1, acquired: false, repositories: [], ready: Promise.resolve([]) };
        entry.ready = this.discover(key, entry);
        this.projects.set(key, entry);
        try {
            return [...await entry.ready];
        } catch (error) {
            this.projects.delete(key);
            throw error;
        }
    }

    protected async discover(key: string, entry: ProjectEntry): Promise<GitRepository[]> {
        // The askpass script is written once, in the background of the first open.
        this.askpass.start().catch(error => console.error('Forge git: askpass setup failed', error));
        const repositories = await discoverRepositories(key);
        entry.repositories = repositories;
        if (this.projects.get(key) === entry && entry.refCount > 0 && !this.disposed) {
            for (const repo of repositories) {
                this.acquire(repo);
            }
            entry.acquired = true;
            this.updateNestedFolders();
            if (repositories.length === 0) {
                this.watchForInit(key, entry);
            }
        }
        return repositories;
    }

    /**
     * A project without a repository: watch its root (not recursive) for `.git` appearing, then discover
     * again and publish the repositories (stage 5 gap: `git init` was not noticed).
     */
    protected watchForInit(key: string, entry: ProjectEntry): void {
        if (this.options.watch === false || this.initWatchers.has(key)) {
            return;
        }
        let watcher: fs.FSWatcher;
        try {
            watcher = fs.watch(key, { persistent: false }, (_event, name) => {
                if (name !== '.git' || !fs.existsSync(path.join(key, '.git'))) {
                    return;
                }
                this.stopInitWatcher(key);
                // Give `git init` a moment to write HEAD and config.
                setTimeout(() => this.rediscover(key, entry).catch(error => console.warn('Forge git: rediscovery failed', error)), 300);
            });
        } catch {
            return;
        }
        watcher.on('error', () => this.stopInitWatcher(key));
        this.initWatchers.set(key, watcher);
    }

    protected stopInitWatcher(key: string): void {
        this.initWatchers.get(key)?.close();
        this.initWatchers.delete(key);
    }

    protected async rediscover(key: string, entry: ProjectEntry): Promise<void> {
        if (this.disposed || this.projects.get(key) !== entry || !entry.acquired) {
            return;
        }
        const repositories = await discoverRepositories(key);
        if (this.disposed || this.projects.get(key) !== entry || !entry.acquired || repositories.length === 0) {
            return;
        }
        entry.repositories = repositories;
        entry.ready = Promise.resolve(repositories);
        for (const repo of repositories) {
            this.acquire(repo);
        }
        this.updateNestedFolders();
        this.onDidChangeRepositories.fire({ projectRoot: key, repositories });
    }

    async closeProject(projectRoot: string): Promise<void> {
        const key = GitService.normalizeRoot(projectRoot);
        const entry = this.projects.get(key);
        if (!entry) {
            return;
        }
        entry.refCount--;
        if (entry.refCount > 0) {
            return;
        }
        this.projects.delete(key);
        this.stopInitWatcher(key);
        const repositories = await entry.ready.catch(() => [] as GitRepository[]);
        if (!entry.acquired) {
            return;
        }
        entry.acquired = false;
        for (const repo of repositories) {
            this.release(repo.root);
        }
        this.updateNestedFolders();
    }

    /** Repositories of an open project (empty when it is not open). */
    repositoriesOf(projectRoot: string): readonly GitRepository[] {
        return this.projects.get(GitService.normalizeRoot(projectRoot))?.repositories ?? [];
    }

    isOpen(repo: string): boolean {
        return this.repos.has(repo);
    }

    protected acquire(repo: GitRepository): void {
        const existing = this.repos.get(repo.root);
        if (existing) {
            existing.refCount++;
            return;
        }
        const handle = new GitRepositoryHandle(repo, {
            console: this.console,
            publishStatus: status => this.onDidChangeStatus.fire(status),
            refsChanged: root => this.onDidChangeRefs.fire(root)
        }, this.options.watchDebounceMs ?? WATCH_DEBOUNCE_MS);
        const content = new GitContent(handle);
        const entry: RepoEntry = {
            repo, handle, content, commits: new CommitRunner(handle, content), ops: new GitOperations(handle),
            log: new GitLogOps(handle, content), rewrite: new GitRewriteOps(handle, content), merge: new GitMergeOps(handle, content),
            stash: new GitStashOps(handle, content), blame: new GitBlameOps(handle, content),
            refCount: 1, fetchRunning: false
        };
        this.repos.set(repo.root, entry);
        if (this.options.watch !== false) {
            handle.startWatching();
        }
        handle.requestStatus().catch(() => undefined);
        this.fetchScheduler.add(repo.root);
    }

    protected release(root: string): void {
        const entry = this.repos.get(root);
        if (!entry) {
            return;
        }
        entry.refCount--;
        if (entry.refCount <= 0) {
            this.repos.delete(root);
            this.fetchScheduler.remove(root);
            entry.handle.dispose();
        }
    }

    /** Each repository's status skips repositories nested inside it. */
    protected updateNestedFolders(): void {
        const roots = [...this.repos.keys()];
        for (const entry of this.repos.values()) {
            const nested = roots
                .filter(root => root !== entry.repo.root && isPathInside(root, entry.repo.root))
                .map(root => path.relative(entry.repo.root, root).split(path.sep).join('/'))
                .sort();
            if (nested.join('\0') !== entry.handle.nestedFolders.join('\0')) {
                entry.handle.nestedFolders = nested;
                if (entry.handle.status) {
                    entry.handle.requestStatus().catch(() => undefined);
                }
            }
        }
    }

    protected entry(repo: string): RepoEntry {
        const entry = this.repos.get(repo);
        if (!entry) {
            throw new Error(`Not an open repository: ${repo}`);
        }
        return entry;
    }

    /**
     * Local History: snapshot the repository's changed files (from the last status) before an operation
     * that rewrites the working tree. Never fails the operation and never waits longer than 2 s.
     */
    protected async beforeOperation(entry: RepoEntry, label: string, paths?: readonly string[]): Promise<void> {
        const hook = this.options.beforeOperation;
        if (!hook) {
            return;
        }
        const relative = paths ?? (entry.handle.lastParsed?.changes ?? []).filter(c => c.kind !== 'deleted').map(c => c.path);
        if (relative.length === 0) {
            return;
        }
        const files = relative.map(p => path.join(entry.repo.root, ...p.split('/')));
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                hook(files, label),
                new Promise<void>(resolve => { timer = setTimeout(resolve, BEFORE_OPERATION_TIMEOUT_MS); })
            ]);
        } catch (error) {
            console.warn('Forge git: Local History snapshot failed', error);
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
        }
    }

    updateSettings(settings: GitSettings): void {
        this.fetchScheduler.setInterval(settings.autoFetchMinutes);
    }

    // -----------------------------------------------------------------------------------------------------
    // Status

    async getStatus(repo: string): Promise<GitStatus | undefined> {
        const entry = this.entry(repo);
        if (!entry.handle.status) {
            await entry.handle.requestStatus();
        }
        return entry.handle.status;
    }

    async refresh(repo: string, paths?: readonly string[]): Promise<void> {
        const entry = this.entry(repo);
        if (paths) {
            for (const p of paths) {
                resolveInRepo(entry.repo.root, p);
            }
        }
        return entry.handle.requestStatus(paths);
    }

    // -----------------------------------------------------------------------------------------------------
    // Content

    async showFile(repo: string, relative: string, ref: string): Promise<string | undefined> {
        return this.entry(repo).content.showFile(relative, ref);
    }

    async getFileDiff(repo: string, relative: string, base?: string): Promise<GitFileDiff> {
        return this.entry(repo).content.getFileDiff(relative, base);
    }

    async getLineChanges(request: GitLineChangesRequest): Promise<GitLineChangesResult> {
        const entry = this.entry(request.repo);
        resolveInRepo(entry.repo.root, request.path);
        return entry.content.getLineChanges(request);
    }

    async findTodos(repo: string, files: readonly GitCommitFile[]): Promise<{ path: string; line: number; text: string }[]> {
        return this.entry(repo).content.findTodos(files);
    }

    // -----------------------------------------------------------------------------------------------------
    // Commit, rollback, add

    async commit(request: GitCommitRequest): Promise<GitCommitResult> {
        return this.entry(request.repo).commits.commit(request);
    }

    cancelCommit(repo: string): void {
        this.repos.get(repo)?.commits.cancel();
    }

    async getHeadMessage(repo: string): Promise<string | undefined> {
        return this.entry(repo).commits.headMessage();
    }

    async rollback(repo: string, paths: readonly string[], options?: { readonly deleteAdded?: boolean }): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        for (const p of paths) {
            resolveInRepo(entry.repo.root, p);
        }
        await entry.handle.requestStatus(paths);
        await this.beforeOperation(entry, 'Before Rollback', paths);
        const changes = new Map<string, GitChange>((entry.handle.lastParsed?.changes ?? []).map(c => [c.path, c]));
        const hasHead = await entry.content.headOid() !== undefined;
        return entry.ops.rollback(paths, changes, hasHead, options?.deleteAdded ?? false);
    }

    async add(repo: string, paths: readonly string[]): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        for (const p of paths) {
            resolveInRepo(entry.repo.root, p);
        }
        return entry.ops.add(paths);
    }

    // -----------------------------------------------------------------------------------------------------
    // Branches

    async getBranches(repo: string): Promise<GitBranches> {
        return this.entry(repo).ops.getBranches();
    }

    async getRemotes(repo: string): Promise<GitRemote[]> {
        return this.entry(repo).ops.getRemotes();
    }

    async checkout(request: GitCheckoutRequest): Promise<GitOperationResult> {
        const entry = this.entry(request.repo);
        await this.beforeOperation(entry, 'Before Checkout');
        return entry.ops.checkout(request);
    }

    async createBranch(repo: string, name: string, startPoint: string, checkout: boolean): Promise<GitOperationResult> {
        return this.entry(repo).ops.createBranch(name, startPoint, checkout);
    }

    async renameBranch(repo: string, oldName: string, newName: string): Promise<GitOperationResult> {
        return this.entry(repo).ops.renameBranch(oldName, newName);
    }

    async deleteBranch(repo: string, name: string, options: { readonly force: boolean; readonly remote?: boolean }, prompter?: GitPrompter): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        return entry.ops.deleteBranch(name, options, this.askpassFactory(entry, prompter));
    }

    async merge(repo: string, ref: string): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Merge');
        return entry.ops.merge(ref);
    }

    async rebase(repo: string, onto: string): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Rebase');
        return entry.ops.rebase(onto);
    }

    async diffRefs(repo: string, from: string, to: string): Promise<GitChange[]> {
        return this.entry(repo).ops.diffRefs(from, to);
    }

    // -----------------------------------------------------------------------------------------------------
    // Network

    protected askpassFactory(entry: RepoEntry, prompter: GitPrompter | undefined): AskpassFactory {
        return onPrompt => this.askpass.createSession(
            prompter ? prompt => prompter({ repo: entry.repo.root, prompt, secret: isSecretPrompt(prompt) }) : undefined,
            onPrompt);
    }

    async getOutgoing(request: GitOutgoingRequest): Promise<GitOutgoing> {
        return this.entry(request.repo).ops.getOutgoing(request);
    }

    async push(request: GitPushRequest, prompter?: GitPrompter): Promise<GitOperationResult> {
        const entry = this.entry(request.repo);
        return entry.ops.push(request, this.askpassFactory(entry, prompter));
    }

    async pull(request: GitPullRequest, prompter?: GitPrompter): Promise<GitOperationResult> {
        const entry = this.entry(request.repo);
        await this.beforeOperation(entry, 'Before Update Project');
        const result = await entry.ops.pull(request, this.askpassFactory(entry, prompter));
        if (result.ok) {
            entry.lastFetchAt = Date.now();
            this.onDidChangeFetchInfo.fire(await this.getFetchInfo(entry.repo.root));
        }
        return result;
    }

    async fetch(repo: string, prompter?: GitPrompter): Promise<GitOperationResult> {
        return this.runFetch(this.entry(repo), prompter, false);
    }

    protected async backgroundFetch(repo: string): Promise<void> {
        const entry = this.repos.get(repo);
        if (!entry || entry.fetchRunning || !await entry.ops.hasRemotes()) {
            return;
        }
        await this.runFetch(entry, undefined, true);
    }

    protected async runFetch(entry: RepoEntry, prompter: GitPrompter | undefined, background: boolean): Promise<GitOperationResult> {
        entry.fetchRunning = true;
        this.onDidChangeFetchInfo.fire(await this.getFetchInfo(entry.repo.root));
        try {
            const result = await entry.ops.fetch(this.askpassFactory(entry, prompter), background);
            if (result.ok) {
                entry.lastFetchAt = Date.now();
            }
            return result;
        } finally {
            entry.fetchRunning = false;
            if (this.repos.get(entry.repo.root) === entry) {
                this.onDidChangeFetchInfo.fire(await this.getFetchInfo(entry.repo.root));
            }
        }
    }

    async getFetchInfo(repo: string): Promise<GitFetchInfo> {
        const entry = this.entry(repo);
        let lastFetchAt = entry.lastFetchAt;
        if (lastFetchAt === undefined) {
            try {
                lastFetchAt = (await fs.promises.stat(path.join(entry.repo.gitDir, 'FETCH_HEAD'))).mtimeMs;
            } catch {
                // Never fetched.
            }
        }
        return lastFetchAt !== undefined
            ? { repo, lastFetchAt: Math.round(lastFetchAt), running: entry.fetchRunning }
            : { repo, running: entry.fetchRunning };
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6: Log (node/core/log)

    async getLog(request: GitLogRequest): Promise<GitLogPage> {
        return this.entry(request.repo).log.getLog(request);
    }

    async getCommitDetails(repo: string, oid: string): Promise<GitCommitDetails> {
        return this.entry(repo).log.getCommitDetails(oid);
    }

    async getContainingRefs(repo: string, oid: string): Promise<GitContainingRefs> {
        return this.entry(repo).log.getContainingRefs(oid);
    }

    async getAuthors(repo: string): Promise<GitAuthor[]> {
        return this.entry(repo).log.getAuthors();
    }

    async getChanges(repo: string, from: string, to: string): Promise<GitChange[]> {
        return this.entry(repo).log.getChanges(from, to);
    }

    async createTag(repo: string, name: string, ref: string, message?: string): Promise<GitOperationResult> {
        return this.entry(repo).log.createTag(name, ref, message);
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6: rewrite (node/core/rewrite)

    async cherryPick(repo: string, oids: readonly string[]): Promise<GitStoppedResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Cherry-Pick');
        return entry.rewrite.cherryPick(oids);
    }

    async revert(repo: string, oids: readonly string[]): Promise<GitStoppedResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Revert');
        return entry.rewrite.revert(oids);
    }

    async reset(repo: string, ref: string, mode: GitResetMode): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Reset');
        return entry.rewrite.reset(ref, mode);
    }

    async getRebasePlan(repo: string, oid: string): Promise<GitRebasePlan> {
        return this.entry(repo).rewrite.getRebasePlan(oid);
    }

    async interactiveRebase(request: GitInteractiveRebaseRequest): Promise<GitStoppedResult> {
        const entry = this.entry(request.repo);
        await this.beforeOperation(entry, 'Before Rebase');
        return entry.rewrite.interactiveRebase(request);
    }

    async continueOperation(repo: string): Promise<GitStoppedResult> {
        return this.entry(repo).rewrite.continueOperation();
    }

    async abortOperation(repo: string): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        await this.beforeOperation(entry, 'Before Abort');
        return entry.rewrite.abortOperation();
    }

    async skipOperation(repo: string): Promise<GitStoppedResult> {
        return this.entry(repo).rewrite.skipOperation();
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6: conflicts and merge (node/core/merge)

    async getConflicts(repo: string): Promise<GitConflicts> {
        return this.entry(repo).merge.getConflicts();
    }

    async getMergeModel(repo: string, relative: string): Promise<GitMergeModel> {
        const entry = this.entry(repo);
        resolveInRepo(entry.repo.root, relative);
        return entry.merge.getMergeModel(relative);
    }

    async acceptConflictSide(repo: string, paths: readonly string[], side: 'ours' | 'theirs'): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        for (const p of paths) {
            resolveInRepo(entry.repo.root, p);
        }
        await this.beforeOperation(entry, side === 'ours' ? 'Before Accept Yours' : 'Before Accept Theirs', paths);
        return entry.merge.acceptConflictSide(paths, side);
    }

    async resolveConflict(repo: string, relative: string, text: string | undefined): Promise<GitOperationResult> {
        const entry = this.entry(repo);
        resolveInRepo(entry.repo.root, relative);
        return entry.merge.resolveConflict(relative, text);
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6: stash and shelf (node/core/stash)

    async getStashes(repo: string): Promise<GitStashEntry[]> {
        return this.entry(repo).stash.getStashes();
    }

    async stash(request: GitStashRequest): Promise<GitOperationResult> {
        const entry = this.entry(request.repo);
        for (const p of request.paths ?? []) {
            resolveInRepo(entry.repo.root, p);
        }
        await this.beforeOperation(entry, 'Before Stash', request.paths);
        return entry.stash.stash(request);
    }

    async unstash(request: GitUnstashRequest): Promise<GitStoppedResult> {
        const entry = this.entry(request.repo);
        await this.beforeOperation(entry, 'Before Unstash');
        return entry.stash.unstash(request);
    }

    async dropStash(repo: string, ref: string): Promise<GitOperationResult> {
        return this.entry(repo).stash.dropStash(ref);
    }

    async clearStashes(repo: string): Promise<GitOperationResult> {
        return this.entry(repo).stash.clearStashes();
    }

    async getStashChanges(repo: string, ref: string): Promise<GitChange[]> {
        return this.entry(repo).stash.getStashChanges(ref);
    }

    protected shelfRepository(root: string): ShelfRepository | undefined {
        const entry = this.repos.get(root);
        return entry ? { handle: entry.handle, content: entry.content } : undefined;
    }

    async getShelves(projectId: string): Promise<GitShelf[]> {
        return this.shelf.getShelves(projectId);
    }

    async shelve(request: GitShelveRequest): Promise<GitOperationResult & { readonly shelf?: GitShelf }> {
        const entry = this.entry(request.repo);
        for (const p of request.paths) {
            resolveInRepo(entry.repo.root, p);
        }
        await this.beforeOperation(entry, 'Before Shelve', request.paths);
        return this.shelf.shelve(request, { handle: entry.handle, content: entry.content });
    }

    async unshelve(request: GitUnshelveRequest): Promise<GitStoppedResult> {
        const root = await this.shelf.repoOf(request.projectId, request.shelfId);
        const entry = root !== undefined ? this.repos.get(root) : undefined;
        if (entry) {
            await this.beforeOperation(entry, 'Before Unshelve');
        }
        return this.shelf.unshelve(request, r => this.shelfRepository(r));
    }

    async deleteShelf(projectId: string, shelfId: string): Promise<void> {
        return this.shelf.deleteShelf(projectId, shelfId);
    }

    async renameShelf(projectId: string, shelfId: string, name: string): Promise<void> {
        return this.shelf.renameShelf(projectId, shelfId, name);
    }

    async getShelvedFile(projectId: string, shelfId: string, relative: string): Promise<GitShelvedFileContent> {
        return this.shelf.getShelvedFile(projectId, shelfId, relative, r => this.shelfRepository(r));
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6: annotate and file history (node/core/blame)

    async blame(request: GitBlameRequest): Promise<GitBlame> {
        const entry = this.entry(request.repo);
        resolveInRepo(entry.repo.root, request.path);
        return entry.blame.blame(request);
    }

    async getFileHistory(request: GitFileHistoryRequest): Promise<GitFileHistoryPage> {
        const entry = this.entry(request.repo);
        resolveInRepo(entry.repo.root, request.path);
        return entry.blame.getFileHistory(request);
    }

    // -----------------------------------------------------------------------------------------------------
    // Console, changelists

    getConsole(projectRoot: string): GitConsoleSnapshotItem[] {
        return this.console.snapshot(new Set(this.repositoriesOf(projectRoot).map(r => r.root)));
    }

    async getChangelists(projectId: string): Promise<GitChangelistsData | undefined> {
        return this.changelists.get(projectId);
    }

    async saveChangelists(projectId: string, data: GitChangelistsData): Promise<void> {
        return this.changelists.save(projectId, data);
    }

    dispose(): void {
        this.disposed = true;
        for (const entry of this.repos.values()) {
            entry.handle.dispose();
        }
        this.repos.clear();
        this.projects.clear();
        for (const key of [...this.initWatchers.keys()]) {
            this.stopInitWatcher(key);
        }
        this.fetchScheduler.dispose();
        this.askpass.dispose();
        this.changelists.dispose();
        this.onDidChangeStatus.dispose();
        this.onDidChangeRepositories.dispose();
        this.onDidChangeFetchInfo.dispose();
        this.onDidChangeRefs.dispose();
        this.console.dispose();
    }
}
