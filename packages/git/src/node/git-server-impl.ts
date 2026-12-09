import { randomUUID } from 'crypto';
import type {
    GitBranches, GitChange, GitChangelistsData, GitCheckoutRequest, GitClient, GitCommitFile, GitCommitRequest, GitCommitResult,
    GitConsoleSnapshotItem, GitFetchInfo, GitFileDiff, GitLineChangesRequest, GitLineChangesResult, GitOperationResult, GitOutgoing,
    GitOutgoingRequest, GitPullRequest, GitPushRequest, GitRemote, GitRepository, GitServer, GitSettings, GitStatus
} from '../common/git-protocol.js';
import type {
    GitAuthor, GitBlame, GitBlameRequest, GitCommitDetails, GitConflicts, GitContainingRefs, GitFileHistoryPage, GitFileHistoryRequest,
    GitInteractiveRebaseRequest, GitLogPage, GitLogRequest, GitMergeModel, GitRebasePlan, GitResetMode, GitShelf, GitShelvedFileContent,
    GitShelveRequest, GitStashEntry, GitStashRequest, GitStoppedResult, GitUnshelveRequest, GitUnstashRequest
} from '../common/git-advanced-protocol.js';
import { ASKPASS_TIMEOUT_MS } from './core/askpass.js';
import { GitPrompter, GitService } from './core/git-service.js';

/**
 * GitServer for one RPC connection (one project frontend). Delegates to the shared GitService, forwards
 * only events of the repositories of the projects this connection opened, routes askpass prompts of the
 * operations it started to its own client, and releases its projects when the connection closes.
 */
export class GitServerImpl implements GitServer {

    protected client: GitClient | undefined;
    /** Project roots opened by this connection, with how many times. */
    protected readonly projects = new Map<string, number>();
    protected readonly pendingAskpass = new Map<string, { resolve: (value: string | undefined) => void; timer: ReturnType<typeof setTimeout> }>();
    protected readonly subscriptions: (() => void)[] = [];
    protected disposed = false;

    constructor(protected readonly service: GitService, protected readonly askpassTimeoutMs: number = ASKPASS_TIMEOUT_MS) {
        this.subscriptions.push(
            service.onDidChangeStatus.on(status => this.ifOwn(status.repo, client => client.onDidChangeStatus(status))),
            service.onDidChangeFetchInfo.on(info => this.ifOwn(info.repo, client => client.onDidChangeFetchInfo(info))),
            service.onDidChangeRefs.on(repo => this.ifOwn(repo, client => client.onDidChangeRefs(repo))),
            service.onConsoleEntry.on(entry => this.ifOwn(entry.repo, client => client.onConsoleEntry(entry))),
            service.onConsoleUpdate.on(update => {
                const repo = service.console.repoOf(update.entryId);
                if (repo !== undefined) {
                    this.ifOwn(repo, client => client.onConsoleUpdate(update));
                }
            }),
            service.onDidChangeRepositories.on(event => {
                const key = GitService.normalizeRoot(event.projectRoot);
                if (this.projects.has(key)) {
                    this.client?.onDidChangeRepositories(key, event.repositories);
                }
            })
        );
    }

    setClient(client: GitClient | undefined): void {
        this.client = client;
    }

    getClient(): GitClient | undefined {
        return this.client;
    }

    protected owns(repo: string): boolean {
        for (const project of this.projects.keys()) {
            if (this.service.repositoriesOf(project).some(r => r.root === repo)) {
                return true;
            }
        }
        return false;
    }

    protected ifOwn(repo: string, send: (client: GitClient) => void): void {
        const client = this.client;
        if (!client || this.disposed || !this.owns(repo)) {
            return;
        }
        try {
            send(client);
        } catch (error) {
            console.warn('Forge git: cannot notify the client', error);
        }
    }

    /** Operations on repositories this connection did not open are refused. */
    protected check(repo: string): void {
        if (this.disposed) {
            throw new Error('The git connection is closed');
        }
        if (!this.owns(repo)) {
            throw new Error(`Not a repository of an open project: ${repo}`);
        }
    }

    /** Prompts this connection's client (the askpass dialog); 5 min without an answer = cancel. */
    protected readonly prompter: GitPrompter = request => new Promise<string | undefined>(resolve => {
        const client = this.client;
        if (!client || this.disposed) {
            resolve(undefined);
            return;
        }
        const id = randomUUID();
        const timer = setTimeout(() => this.settleAskpass(id, undefined), this.askpassTimeoutMs);
        this.pendingAskpass.set(id, { resolve, timer });
        try {
            client.onAskpass({ id, ...request });
        } catch {
            this.settleAskpass(id, undefined);
        }
    });

    protected settleAskpass(id: string, value: string | undefined): void {
        const pending = this.pendingAskpass.get(id);
        if (pending) {
            this.pendingAskpass.delete(id);
            clearTimeout(pending.timer);
            pending.resolve(value);
        }
    }

    async openProject(projectRoot: string): Promise<GitRepository[]> {
        if (this.disposed) {
            throw new Error('The git connection is closed');
        }
        const key = GitService.normalizeRoot(projectRoot);
        this.projects.set(key, (this.projects.get(key) ?? 0) + 1);
        try {
            // If the connection closes meanwhile, dispose() releases this project (it is counted already).
            return await this.service.openProject(key);
        } catch (error) {
            this.forget(key);
            throw error;
        }
    }

    protected forget(key: string): void {
        const count = (this.projects.get(key) ?? 0) - 1;
        if (count > 0) {
            this.projects.set(key, count);
        } else {
            this.projects.delete(key);
        }
    }

    async closeProject(projectRoot: string): Promise<void> {
        const key = GitService.normalizeRoot(projectRoot);
        if (!this.projects.has(key)) {
            return;
        }
        this.forget(key);
        await this.service.closeProject(key);
    }

    async updateSettings(settings: GitSettings): Promise<void> {
        this.service.updateSettings(settings);
    }

    async getStatus(repo: string): Promise<GitStatus | undefined> {
        this.check(repo);
        return this.service.getStatus(repo);
    }

    async refresh(repo: string, paths?: readonly string[]): Promise<void> {
        this.check(repo);
        return this.service.refresh(repo, paths);
    }

    async showFile(repo: string, path: string, ref: string): Promise<string | undefined> {
        this.check(repo);
        return this.service.showFile(repo, path, ref);
    }

    async getFileDiff(repo: string, path: string, base?: string): Promise<GitFileDiff> {
        this.check(repo);
        return this.service.getFileDiff(repo, path, base);
    }

    async getLineChanges(request: GitLineChangesRequest): Promise<GitLineChangesResult> {
        this.check(request.repo);
        return this.service.getLineChanges(request);
    }

    async findTodos(repo: string, files: readonly GitCommitFile[]): Promise<readonly { readonly path: string; readonly line: number; readonly text: string }[]> {
        this.check(repo);
        return this.service.findTodos(repo, files);
    }

    async commit(request: GitCommitRequest): Promise<GitCommitResult> {
        this.check(request.repo);
        return this.service.commit(request);
    }

    async cancelCommit(repo: string): Promise<void> {
        this.check(repo);
        this.service.cancelCommit(repo);
    }

    async getHeadMessage(repo: string): Promise<string | undefined> {
        this.check(repo);
        return this.service.getHeadMessage(repo);
    }

    async rollback(repo: string, paths: readonly string[], options?: { readonly deleteAdded?: boolean }): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.rollback(repo, paths, options);
    }

    async add(repo: string, paths: readonly string[]): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.add(repo, paths);
    }

    async getBranches(repo: string): Promise<GitBranches> {
        this.check(repo);
        return this.service.getBranches(repo);
    }

    async getRemotes(repo: string): Promise<GitRemote[]> {
        this.check(repo);
        return this.service.getRemotes(repo);
    }

    async checkout(request: GitCheckoutRequest): Promise<GitOperationResult> {
        this.check(request.repo);
        return this.service.checkout(request);
    }

    async createBranch(repo: string, name: string, startPoint: string, checkout: boolean): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.createBranch(repo, name, startPoint, checkout);
    }

    async renameBranch(repo: string, oldName: string, newName: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.renameBranch(repo, oldName, newName);
    }

    async deleteBranch(repo: string, name: string, options: { readonly force: boolean; readonly remote?: boolean }): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.deleteBranch(repo, name, options, this.prompter);
    }

    async merge(repo: string, ref: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.merge(repo, ref);
    }

    async rebase(repo: string, onto: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.rebase(repo, onto);
    }

    async diffRefs(repo: string, from: string, to: string): Promise<readonly GitChange[]> {
        this.check(repo);
        return this.service.diffRefs(repo, from, to);
    }

    async getOutgoing(request: GitOutgoingRequest): Promise<GitOutgoing> {
        this.check(request.repo);
        return this.service.getOutgoing(request);
    }

    async push(request: GitPushRequest): Promise<GitOperationResult> {
        this.check(request.repo);
        return this.service.push(request, this.prompter);
    }

    async pull(request: GitPullRequest): Promise<GitOperationResult> {
        this.check(request.repo);
        return this.service.pull(request, this.prompter);
    }

    async fetch(repo: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.fetch(repo, this.prompter);
    }

    async getFetchInfo(repo: string): Promise<GitFetchInfo> {
        this.check(repo);
        return this.service.getFetchInfo(repo);
    }

    async answerAskpass(id: string, value: string | undefined): Promise<void> {
        this.settleAskpass(id, value ?? undefined);
    }

    async getConsole(projectRoot: string): Promise<GitConsoleSnapshotItem[]> {
        const key = GitService.normalizeRoot(projectRoot);
        return this.projects.has(key) ? this.service.getConsole(key) : [];
    }

    async getChangelists(projectId: string): Promise<GitChangelistsData | undefined> {
        return this.service.getChangelists(projectId);
    }

    async saveChangelists(projectId: string, data: GitChangelistsData): Promise<void> {
        return this.service.saveChangelists(projectId, data);
    }

    // -----------------------------------------------------------------------------------------------------
    // Stage 6 (GitAdvancedServer): thin checks + delegation to GitService

    async getLog(request: GitLogRequest): Promise<GitLogPage> {
        this.check(request.repo);
        return this.service.getLog(request);
    }

    async getCommitDetails(repo: string, oid: string): Promise<GitCommitDetails> {
        this.check(repo);
        return this.service.getCommitDetails(repo, oid);
    }

    async getContainingRefs(repo: string, oid: string): Promise<GitContainingRefs> {
        this.check(repo);
        return this.service.getContainingRefs(repo, oid);
    }

    async getAuthors(repo: string): Promise<GitAuthor[]> {
        this.check(repo);
        return this.service.getAuthors(repo);
    }

    async getChanges(repo: string, from: string, to: string): Promise<readonly GitChange[]> {
        this.check(repo);
        return this.service.getChanges(repo, from, to);
    }

    async createTag(repo: string, name: string, ref: string, message?: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.createTag(repo, name, ref, message);
    }

    async cherryPick(repo: string, oids: readonly string[]): Promise<GitStoppedResult> {
        this.check(repo);
        return this.service.cherryPick(repo, oids);
    }

    async revert(repo: string, oids: readonly string[]): Promise<GitStoppedResult> {
        this.check(repo);
        return this.service.revert(repo, oids);
    }

    async reset(repo: string, ref: string, mode: GitResetMode): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.reset(repo, ref, mode);
    }

    async getRebasePlan(repo: string, oid: string): Promise<GitRebasePlan> {
        this.check(repo);
        return this.service.getRebasePlan(repo, oid);
    }

    async interactiveRebase(request: GitInteractiveRebaseRequest): Promise<GitStoppedResult> {
        this.check(request.repo);
        return this.service.interactiveRebase(request);
    }

    async continueOperation(repo: string): Promise<GitStoppedResult> {
        this.check(repo);
        return this.service.continueOperation(repo);
    }

    async abortOperation(repo: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.abortOperation(repo);
    }

    async skipOperation(repo: string): Promise<GitStoppedResult> {
        this.check(repo);
        return this.service.skipOperation(repo);
    }

    async getConflicts(repo: string): Promise<GitConflicts> {
        this.check(repo);
        return this.service.getConflicts(repo);
    }

    async getMergeModel(repo: string, path: string): Promise<GitMergeModel> {
        this.check(repo);
        return this.service.getMergeModel(repo, path);
    }

    async acceptConflictSide(repo: string, paths: readonly string[], side: 'ours' | 'theirs'): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.acceptConflictSide(repo, paths, side);
    }

    async resolveConflict(repo: string, path: string, text: string | undefined): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.resolveConflict(repo, path, text ?? undefined);
    }

    async getStashes(repo: string): Promise<GitStashEntry[]> {
        this.check(repo);
        return this.service.getStashes(repo);
    }

    async stash(request: GitStashRequest): Promise<GitOperationResult> {
        this.check(request.repo);
        return this.service.stash(request);
    }

    async unstash(request: GitUnstashRequest): Promise<GitStoppedResult> {
        this.check(request.repo);
        return this.service.unstash(request);
    }

    async dropStash(repo: string, ref: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.dropStash(repo, ref);
    }

    async clearStashes(repo: string): Promise<GitOperationResult> {
        this.check(repo);
        return this.service.clearStashes(repo);
    }

    async getStashChanges(repo: string, ref: string): Promise<readonly GitChange[]> {
        this.check(repo);
        return this.service.getStashChanges(repo, ref);
    }

    async getShelves(projectId: string): Promise<GitShelf[]> {
        return this.service.getShelves(projectId);
    }

    async shelve(request: GitShelveRequest): Promise<GitOperationResult & { readonly shelf?: GitShelf }> {
        this.check(request.repo);
        return this.service.shelve(request);
    }

    async unshelve(request: GitUnshelveRequest): Promise<GitStoppedResult> {
        return this.service.unshelve(request);
    }

    async deleteShelf(projectId: string, shelfId: string): Promise<void> {
        return this.service.deleteShelf(projectId, shelfId);
    }

    async renameShelf(projectId: string, shelfId: string, name: string): Promise<void> {
        return this.service.renameShelf(projectId, shelfId, name);
    }

    async getShelvedFile(projectId: string, shelfId: string, path: string): Promise<GitShelvedFileContent> {
        return this.service.getShelvedFile(projectId, shelfId, path);
    }

    async blame(request: GitBlameRequest): Promise<GitBlame> {
        this.check(request.repo);
        return this.service.blame(request);
    }

    async getFileHistory(request: GitFileHistoryRequest): Promise<GitFileHistoryPage> {
        this.check(request.repo);
        return this.service.getFileHistory(request);
    }

    /** The connection closed: cancel its prompts, release its projects, stop forwarding events. */
    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        for (const id of [...this.pendingAskpass.keys()]) {
            this.settleAskpass(id, undefined);
        }
        for (const unsubscribe of this.subscriptions) {
            unsubscribe();
        }
        this.subscriptions.length = 0;
        const projects = [...this.projects.entries()];
        this.projects.clear();
        for (const [root, count] of projects) {
            for (let i = 0; i < count; i++) {
                this.service.closeProject(root).catch(error => console.warn('Forge git: cannot close a project', error));
            }
        }
        this.client = undefined;
    }
}
