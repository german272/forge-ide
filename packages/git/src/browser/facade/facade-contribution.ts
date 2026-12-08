import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { DEFAULT_PULL_MODE, PULL_MODE_PREFERENCE } from '../../common/git-preferences.js';
import type { GitOperationResult, GitPullMode, GitRemote } from '../../common/git-protocol.js';
import { GitFacadeCommands } from '../../common/facade/facade-protocol.js';
import type { FacadeRepositoryDto, FacadeSnapshot, FacadeStateRequest, FacadeWriteRequest, FacadeWriteResult } from '../../common/facade/facade-protocol.js';
import { GitRepositories } from '../git-frontend-api.js';
import { commitFiles, isWriteRequest, pushRequest, splitCleanPaths, toRepositoryDto } from './facade-model.js';

/** Pushes to the extension are batched: a burst of status / refs events becomes one DID_CHANGE. */
const PUSH_DELAY_MS = 100;

function parseStateRequest(value: unknown): FacadeStateRequest {
    if (typeof value !== 'object' || value === null) {
        return {};
    }
    const record = value as Record<string, unknown>;
    const roots = Array.isArray(record.roots) ? record.roots.filter((root): root is string => typeof root === 'string') : undefined;
    return { ...(roots ? { roots } : {}), reloadRemotes: record.reloadRemotes === true };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Frontend side of the `vscode.git` facade (packages/git/vscode-extension). The eager part is two hidden commands
 * (no label → not in the palette) the extension calls:
 *   - GET_STATE: the project's repositories from GitRepositories (+ remotes, cached per repository). The first
 *     call starts the bridge: status / refs / repository events are pushed to the extension (DID_CHANGE,
 *     batched) while it is active. Nothing runs when no plugin asks for `vscode.git`.
 *   - WRITE: API writes through GitServer, i.e. GitService's queue, the Git Console and askpass.
 */
@injectable()
export class GitFacadeContribution implements CommandContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(CommandRegistry) protected readonly commands!: CommandRegistry;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    protected readonly toDispose = new DisposableCollection();
    protected bridgeStarted = false;
    protected readonly remotes = new Map<string, Promise<readonly GitRemote[]>>();
    protected readonly refsVersions = new Map<string, number>();
    protected readonly dirty = new Set<string>();
    protected allDirty = false;
    protected timer: ReturnType<typeof setTimeout> | undefined;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand({ id: GitFacadeCommands.GET_STATE }, {
            execute: (request?: unknown) => this.getState(parseStateRequest(request))
        });
        registry.registerCommand({ id: GitFacadeCommands.WRITE }, {
            execute: (request?: unknown) => this.write(request)
        });
    }

    async getState(request: FacadeStateRequest): Promise<FacadeSnapshot> {
        await this.repositories.ready;
        this.startBridge();
        const roots = this.roots();
        const wanted = request.roots ? request.roots.filter(root => roots.includes(root)) : roots;
        if (request.reloadRemotes) {
            for (const root of wanted) {
                this.remotes.delete(root);
            }
        }
        return { roots, repositories: await this.dtos(wanted) };
    }

    protected roots(): string[] {
        return this.repositories.repositories.map(repository => repository.root);
    }

    protected async dtos(roots: readonly string[]): Promise<FacadeRepositoryDto[]> {
        const result = await Promise.all(roots.map(root => this.dto(root)));
        return result.filter((dto): dto is FacadeRepositoryDto => dto !== undefined);
    }

    protected async dto(root: string): Promise<FacadeRepositoryDto | undefined> {
        const repository = this.repositories.repositories.find(candidate => candidate.root === root);
        if (!repository) {
            return undefined;
        }
        const remotes = await this.remotesOf(root);
        return toRepositoryDto(repository, this.repositories.getStatus(root), remotes, this.refsVersions.get(root) ?? 0);
    }

    protected remotesOf(root: string): Promise<readonly GitRemote[]> {
        let remotes = this.remotes.get(root);
        if (!remotes) {
            remotes = this.repositories.server.getRemotes(root).catch(() => []);
            this.remotes.set(root, remotes);
        }
        return remotes;
    }

    // -----------------------------------------------------------------------------------------------------
    // Bridge: GitRepositories events → DID_CHANGE

    protected startBridge(): void {
        if (this.bridgeStarted) {
            return;
        }
        this.bridgeStarted = true;
        this.toDispose.push(this.repositories.onDidChangeRepositories(() => this.schedule()));
        this.toDispose.push(this.repositories.onDidChangeStatus(status => this.schedule(status.repo)));
        this.toDispose.push(this.repositories.onDidChangeRefs(root => {
            this.refsVersions.set(root, (this.refsVersions.get(root) ?? 0) + 1);
            this.remotes.delete(root);
            this.schedule(root);
        }));
    }

    protected schedule(root?: string): void {
        if (root === undefined) {
            this.allDirty = true;
        } else {
            this.dirty.add(root);
        }
        if (this.timer === undefined) {
            this.timer = setTimeout(() => {
                this.timer = undefined;
                this.flush().catch(error => console.warn('[git facade] Could not update the vscode.git extension:', error));
            }, PUSH_DELAY_MS);
        }
    }

    protected async flush(): Promise<void> {
        const all = this.allDirty;
        const dirty = [...this.dirty];
        this.allDirty = false;
        this.dirty.clear();
        // The extension registers DID_CHANGE when it activates; after a plugin host restart it asks GET_STATE again.
        if (!this.commands.getCommand(GitFacadeCommands.DID_CHANGE)) {
            return;
        }
        const roots = this.roots();
        const targets = all ? roots : dirty.filter(root => roots.includes(root));
        const snapshot: FacadeSnapshot = { roots, repositories: await this.dtos(targets) };
        await this.commands.executeCommand(GitFacadeCommands.DID_CHANGE, snapshot);
    }

    // -----------------------------------------------------------------------------------------------------
    // Writes

    async write(raw: unknown): Promise<FacadeWriteResult> {
        if (!isWriteRequest(raw)) {
            return { ok: false, error: 'Invalid git facade request' };
        }
        const request = raw;
        if (!this.roots().includes(request.repo)) {
            return { ok: false, error: `'${request.repo}' is not a repository of this project` };
        }
        let result: GitOperationResult | { ok: boolean; error?: string };
        try {
            result = await this.run(request);
        } catch (error) {
            result = { ok: false, error: errorMessage(error) };
        }
        const state = await this.dto(request.repo);
        const error = result.ok ? undefined : (result.error || ('output' in result ? result.output : '') || `git ${request.op} failed`);
        return { ok: result.ok, ...(error !== undefined ? { error } : {}), ...(state ? { state } : {}) };
    }

    protected async run(request: FacadeWriteRequest): Promise<GitOperationResult | { ok: boolean; error?: string }> {
        const server = this.repositories.server;
        const repo = request.repo;
        switch (request.op) {
            case 'commit': {
                const status = this.repositories.getStatus(repo);
                const files = commitFiles(status?.changes ?? [], request.all);
                if (files.length === 0 && !request.amend) {
                    return { ok: false, error: 'No changes added to commit' };
                }
                const message = request.amend && !request.message.trim() ? (await server.getHeadMessage(repo)) ?? '' : request.message;
                const committed = await server.commit({ repo, message, files, amend: !!request.amend, runHooks: !request.noVerify });
                return committed.error !== undefined ? { ok: committed.ok, error: committed.error } : { ok: committed.ok };
            }
            case 'checkout':
                return server.checkout({ repo, ref: request.ref });
            case 'createBranch':
                return server.createBranch(repo, request.name, request.ref ?? 'HEAD', request.checkout);
            case 'deleteBranch':
                return server.deleteBranch(repo, request.name, { force: request.force });
            case 'fetch':
                return server.fetch(repo);
            case 'pull': {
                const mode = this.preferences.get<string>(PULL_MODE_PREFERENCE, DEFAULT_PULL_MODE) === 'rebase' ? 'rebase' : 'merge';
                return server.pull({ repo, mode: mode satisfies GitPullMode });
            }
            case 'push': {
                const target = pushRequest(request, this.repositories.getStatus(repo), await this.remotesOf(repo));
                return typeof target === 'string' ? { ok: false, error: target } : server.push(target);
            }
            case 'add':
                return server.add(repo, request.paths);
            case 'clean': {
                const { untracked, tracked } = splitCleanPaths(request.paths, this.repositories.getStatus(repo)?.changes ?? []);
                const results: GitOperationResult[] = [];
                if (untracked.length > 0) {
                    results.push(await server.rollback(repo, untracked, { deleteAdded: true }));
                }
                if (tracked.length > 0) {
                    results.push(await server.rollback(repo, tracked));
                }
                const failed = results.find(r => !r.ok);
                return failed ?? { ok: true };
            }
            case 'merge':
                return server.merge(repo, request.ref);
            case 'mergeAbort':
                return server.abortOperation(repo);
            case 'rebase':
                return server.rebase(repo, request.onto);
            case 'tag':
                return server.createTag(repo, request.name, request.ref, request.message);
            case 'stash':
                return server.stash({ repo, includeUntracked: request.includeUntracked, keepIndex: false, ...(request.message ? { message: request.message } : {}) });
            case 'unstash':
                return server.unstash({ repo, ref: `stash@{${request.index}}`, pop: request.pop, reinstateIndex: false });
            case 'dropStash':
                return server.dropStash(repo, `stash@{${request.index}}`);
            case 'status':
                await server.refresh(repo);
                return { ok: true };
        }
    }
}
