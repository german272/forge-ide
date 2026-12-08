import { inject, injectable } from '@theia/core/shared/inversify';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { Emitter, Event } from '@theia/core/lib/common/event';
import URI from '@theia/core/lib/common/uri';
import type { GitChange, GitFetchInfo, GitRepository, GitServer, GitSettings, GitStatus } from '../../common/git-protocol.js';
import type { GitRepositories } from '../git-frontend-api.js';
import { GitClientImpl } from './git-client.js';
import { deepestRoot, isEqualOrInside, joinPath, relativeTo, trimSlash } from './git-paths.js';

/** Lazily resolves the RPC proxy, so the connection is only opened when git is first used. */
export const GitServerProvider = Symbol('GitServerProvider');
export type GitServerProvider = () => GitServer;

interface RepositoryState {
    readonly repository: GitRepository;
    status: GitStatus | undefined;
    /** Repository-relative path → change. */
    changes: Map<string, GitChange>;
}

function fsPathOf(file: URI | string): string {
    return trimSlash(typeof file === 'string' ? file : file.path.fsPath());
}

/**
 * The git model of this frontend's project: repositories, their latest statuses and fetch info, fed by
 * GitServer events. `start` is called by GitCoreContribution once the layout is up and the browser is
 * idle; nothing here runs on the startup critical path.
 */
@injectable()
export class GitRepositoriesImpl implements GitRepositories {

    @inject(GitServerProvider) protected readonly serverProvider!: GitServerProvider;
    @inject(GitClientImpl) protected readonly client!: GitClientImpl;

    protected projectRootPath: string | undefined;
    protected readonly states = new Map<string, RepositoryState>();
    protected readonly fetchInfos = new Map<string, GitFetchInfo>();
    protected readonly readyDeferred = new Deferred<void>();
    protected started = false;
    protected changeCount = 0;

    protected readonly onDidChangeRepositoriesEmitter = new Emitter<void>();
    readonly onDidChangeRepositories: Event<void> = this.onDidChangeRepositoriesEmitter.event;
    protected readonly onDidChangeStatusEmitter = new Emitter<GitStatus>();
    readonly onDidChangeStatus: Event<GitStatus> = this.onDidChangeStatusEmitter.event;
    protected readonly onDidChangeFetchInfoEmitter = new Emitter<GitFetchInfo>();
    readonly onDidChangeFetchInfo: Event<GitFetchInfo> = this.onDidChangeFetchInfoEmitter.event;
    protected readonly onDidChangeRefsEmitter = new Emitter<string>();
    readonly onDidChangeRefs: Event<string> = this.onDidChangeRefsEmitter.event;

    get server(): GitServer {
        return this.serverProvider();
    }

    get ready(): Promise<void> {
        return this.readyDeferred.promise;
    }

    /** Absolute path of the project root once started. */
    get projectRoot(): string | undefined {
        return this.projectRootPath;
    }

    get repositories(): readonly GitRepository[] {
        return Array.from(this.states.values(), state => state.repository);
    }

    get primary(): GitRepository | undefined {
        const repositories = this.repositories;
        if (this.projectRootPath) {
            const containing = deepestRoot(repositories, this.projectRootPath);
            if (containing) {
                return containing;
            }
        }
        return repositories[0];
    }

    get hasChanges(): boolean {
        return this.changeCount > 0;
    }

    /**
     * Opens the project in the backend (once). Without a project root (no workspace) the model stays empty
     * and `ready` resolves right away.
     */
    async start(projectRoot: string | undefined, settings: GitSettings): Promise<void> {
        if (this.started) {
            return this.ready;
        }
        this.started = true;
        if (!projectRoot) {
            this.readyDeferred.resolve();
            return;
        }
        this.projectRootPath = trimSlash(projectRoot);
        this.client.onRepositories(event => {
            if (this.projectRootPath && trimSlash(event.projectRoot) === this.projectRootPath) {
                this.setRepositories(event.repositories);
            }
        });
        this.client.onStatus(status => this.applyStatus(status));
        this.client.onFetchInfo(info => {
            if (this.states.has(info.repo)) {
                this.fetchInfos.set(info.repo, info);
                this.onDidChangeFetchInfoEmitter.fire(info);
            }
        });
        this.client.onRefs(repo => {
            if (this.states.has(repo)) {
                this.onDidChangeRefsEmitter.fire(repo);
            }
        });
        try {
            const server = this.server;
            server.updateSettings(settings).catch(error => console.warn('Forge git: could not send the settings', error));
            const repositories = await server.openProject(this.projectRootPath);
            this.setRepositories(repositories);
            // Statuses normally arrive through events; ask for those that have not arrived yet.
            await Promise.all(this.repositories.map(async repository => {
                if (this.states.get(repository.root)?.status) {
                    return;
                }
                const status = await server.getStatus(repository.root);
                if (status) {
                    this.applyStatus(status);
                }
            }));
        } catch (error) {
            console.error('Forge git: could not open the project', error);
        } finally {
            this.readyDeferred.resolve();
        }
    }

    getStatus(repo: string): GitStatus | undefined {
        return this.states.get(repo)?.status;
    }

    getFetchInfo(repo: string): GitFetchInfo | undefined {
        return this.fetchInfos.get(repo);
    }

    repositoryOf(file: URI | string): GitRepository | undefined {
        return deepestRoot(this.repositories, fsPathOf(file));
    }

    relativePath(repo: GitRepository | string, file: URI | string): string {
        const root = typeof repo === 'string' ? repo : repo.root;
        const path = fsPathOf(file);
        return relativeTo(root, path) ?? path;
    }

    absolutePath(repo: GitRepository | string, path: string): string {
        return joinPath(typeof repo === 'string' ? repo : repo.root, path);
    }

    changeOf(file: URI | string): { readonly repo: GitRepository; readonly change: GitChange } | undefined {
        const path = fsPathOf(file);
        const repository = deepestRoot(this.repositories, path);
        if (!repository) {
            return undefined;
        }
        const relative = relativeTo(repository.root, path);
        const change = relative === undefined ? undefined : this.states.get(repository.root)?.changes.get(relative);
        return change ? { repo: repository, change } : undefined;
    }

    async refreshFiles(files: readonly (URI | string)[]): Promise<void> {
        const byRepo = new Map<string, string[]>();
        for (const file of files) {
            const path = fsPathOf(file);
            const repository = this.repositoryOf(path);
            const relative = repository ? relativeTo(repository.root, path) : undefined;
            if (!repository || relative === undefined || relative === '') {
                continue;
            }
            const paths = byRepo.get(repository.root) ?? [];
            paths.push(relative);
            byRepo.set(repository.root, paths);
        }
        if (byRepo.size === 0) {
            return;
        }
        const server = this.server;
        await Promise.all(Array.from(byRepo, ([repo, paths]) => server.refresh(repo, paths)));
    }

    async refreshAll(): Promise<void> {
        const server = this.server;
        await Promise.all(this.repositories.map(repository => server.refresh(repository.root)));
    }

    /** Pushes new settings (preference change). */
    async updateSettings(settings: GitSettings): Promise<void> {
        if (this.started && this.projectRootPath) {
            await this.server.updateSettings(settings);
        }
    }

    protected setRepositories(repositories: readonly GitRepository[]): void {
        const next = new Map<string, RepositoryState>();
        for (const repository of repositories) {
            if (this.projectRootPath && !this.belongsToProject(repository)) {
                continue;
            }
            const previous = this.states.get(repository.root);
            next.set(repository.root, previous
                ? { repository, status: previous.status, changes: previous.changes }
                : { repository, status: undefined, changes: new Map() });
        }
        const changed = next.size !== this.states.size
            || Array.from(next.keys()).some(root => !this.states.has(root) || this.states.get(root)?.repository.kind !== next.get(root)?.repository.kind);
        this.states.clear();
        for (const [root, state] of next) {
            this.states.set(root, state);
        }
        for (const repo of Array.from(this.fetchInfos.keys())) {
            if (!this.states.has(repo)) {
                this.fetchInfos.delete(repo);
            }
        }
        this.recountChanges();
        if (changed) {
            this.onDidChangeRepositoriesEmitter.fire();
        }
    }

    /** The project root is inside the repository, or the repository inside the project. */
    protected belongsToProject(repository: GitRepository): boolean {
        const root = this.projectRootPath;
        return !root || isEqualOrInside(root, repository.root) || isEqualOrInside(repository.root, root);
    }

    protected applyStatus(status: GitStatus): void {
        const state = this.states.get(status.repo);
        if (!state) {
            return;
        }
        if (state.status && state.status.generation > status.generation) {
            return; // Out of order.
        }
        state.status = status;
        state.changes = new Map(status.changes.map(change => [change.path, change]));
        this.recountChanges();
        this.onDidChangeStatusEmitter.fire(status);
    }

    protected recountChanges(): void {
        let count = 0;
        for (const state of this.states.values()) {
            const changes = state.status?.changes ?? [];
            // The project is a sub-folder of the repository: only its own changes count.
            const prefix = this.projectRootPath ? relativeTo(state.repository.root, this.projectRootPath) : undefined;
            count += prefix ? changes.filter(change => change.path.startsWith(`${prefix}/`)).length : changes.length;
        }
        this.changeCount = count;
    }
}
