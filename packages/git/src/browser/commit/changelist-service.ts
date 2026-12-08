import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { GitChangelistsData } from '../../common/git-protocol.js';
import {
    createChangelist, createChangelistsData, deleteChangelist, moveFiles, pruneFiles, pushMessageHistory, renameChangelist
} from '../../common/changelists.js';
import { GitProjectIdProvider } from '../core/git-project-id.js';
import { GitRepositoriesImpl } from '../core/git-repositories.js';
import { fallbackProjectId } from '../core/git-paths.js';
import { activateChangelist, normalizeChangelists } from './changelist-ops.js';
import { collectCommitFiles } from './commit-files.js';
import { CommitTreeFile, UNVERSIONED_LIST_ID } from './commit-tree.js';

/**
 * Changelists of this project (loaded from / saved to the backend ChangelistStore) and the changed files
 * with the list each one shows in. Fires `onDidChange` when either the lists or the files changed.
 */
@injectable()
export class ChangelistService {

    @inject(GitRepositoriesImpl) protected readonly repositories!: GitRepositoriesImpl;
    @inject(GitProjectIdProvider) @optional() protected readonly projectIdProvider: GitProjectIdProvider | undefined;

    protected current: GitChangelistsData = createChangelistsData();
    protected cachedFiles: CommitTreeFile[] | undefined;
    protected loaded = false;
    protected loading: Promise<void> | undefined;
    protected saving: Promise<void> = Promise.resolve();

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        const changed = () => {
            this.cachedFiles = undefined;
            this.prune();
            this.onDidChangeEmitter.fire();
        };
        this.repositories.onDidChangeStatus(changed);
        this.repositories.onDidChangeRepositories(changed);
        this.load().catch(error => console.error('Forge git: could not load the changelists', error));
    }

    get data(): GitChangelistsData {
        return this.current;
    }

    get isLoaded(): boolean {
        return this.loaded;
    }

    /** Loads once, after the repositories are known. */
    load(): Promise<void> {
        if (!this.loading) {
            this.loading = this.doLoad();
        }
        return this.loading;
    }

    protected async doLoad(): Promise<void> {
        await this.repositories.ready;
        const projectId = this.projectId();
        if (projectId) {
            const stored = await this.repositories.server.getChangelists(projectId);
            this.current = normalizeChangelists(stored);
        }
        this.loaded = true;
        this.cachedFiles = undefined;
        this.prune();
        this.onDidChangeEmitter.fire();
    }

    protected projectId(): string | undefined {
        const provided = this.projectIdProvider?.projectId();
        if (provided) {
            return provided;
        }
        const root = this.repositories.projectRoot;
        return root ? fallbackProjectId(root) : undefined;
    }

    /** The changed files with their list (untracked ones in UNVERSIONED_LIST_ID). */
    get files(): readonly CommitTreeFile[] {
        if (!this.cachedFiles) {
            this.cachedFiles = collectCommitFiles(this.repositories.projectRoot, this.repositories.repositories.map(repository => ({
                root: repository.root,
                name: repository.name,
                status: this.repositories.getStatus(repository.root)
            })), this.current);
        }
        return this.cachedFiles;
    }

    fileOf(path: string): CommitTreeFile | undefined {
        return this.files.find(file => file.path === path);
    }

    // ------------------------------------------------------------------ edits

    move(files: readonly string[], listId: string): void {
        this.update(moveFiles(this.current, files, listId));
    }

    /** Creates a list (optionally moving files into it / making it active); returns its id. */
    create(name: string, options: { readonly files?: readonly string[]; readonly setActive?: boolean; readonly comment?: string } = {}): string {
        let next = this.current;
        if (options.setActive) {
            next = this.pinImplicit(next);
        }
        const created = createChangelist(next, name, { comment: options.comment, setActive: options.setActive });
        next = created.data;
        if (options.files && options.files.length > 0) {
            next = moveFiles(next, options.files, created.id);
        }
        this.update(next);
        return created.id;
    }

    rename(id: string, name: string, comment?: string): void {
        this.update(renameChangelist(this.current, id, name, comment));
    }

    delete(id: string): void {
        this.update(deleteChangelist(this.current, id));
    }

    setActive(id: string): void {
        const implicit = this.files.filter(file => file.listId === this.current.activeId && file.listId !== UNVERSIONED_LIST_ID)
            .map(file => file.path)
            .filter(path => !this.current.lists.some(list => list.files.includes(path)));
        this.update(activateChangelist(this.current, id, implicit));
    }

    addMessage(message: string): void {
        this.update(pushMessageHistory(this.current, message));
    }

    protected pinImplicit(data: GitChangelistsData): GitChangelistsData {
        const named = new Set(data.lists.flatMap(list => list.files));
        const implicit = this.files.filter(file => file.listId !== UNVERSIONED_LIST_ID && !named.has(file.path)).map(file => file.path);
        return implicit.length > 0 ? moveFiles(data, implicit, data.activeId) : data;
    }

    protected update(next: GitChangelistsData): void {
        if (next === this.current) {
            return;
        }
        this.current = next;
        this.cachedFiles = undefined;
        this.onDidChangeEmitter.fire();
        this.save();
    }

    /** Forgets assignments of files that are no longer changed, once every repository has a full status. */
    protected prune(): void {
        if (!this.loaded) {
            return;
        }
        const repositories = this.repositories.repositories;
        const statuses = repositories.map(repository => this.repositories.getStatus(repository.root));
        if (repositories.length === 0 || statuses.some(status => !status || status.truncated)) {
            return;
        }
        const changed = new Set(this.files.map(file => file.path));
        const inRepositories = (file: string) => !!this.repositories.repositoryOf(file);
        const next = pruneFiles(this.current, file => changed.has(file) || !inRepositories(file));
        if (next !== this.current) {
            this.current = next;
            this.cachedFiles = undefined;
            this.save();
        }
    }

    protected save(): void {
        const projectId = this.projectId();
        if (!projectId || !this.loaded) {
            return;
        }
        const data = this.current;
        this.saving = this.saving
            .then(() => this.repositories.server.saveChangelists(projectId, data))
            .catch(error => console.error('Forge git: could not save the changelists', error));
    }
}
