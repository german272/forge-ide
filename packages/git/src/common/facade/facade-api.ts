import type {
    API, APIState, Branch, BranchQuery, Change, Commit, CommitOptions, FacadeDisposable, FacadeEvent, FacadeUri, FetchOptions,
    ForcePushMode, Git, InitOptions, InputBox, LogOptions, PublishEvent, Ref, RefQuery, Remote, Repository, RepositoryState,
    RepositoryUIState, StashOptions, Submodule
} from './git-api.js';
import { RefType } from './git-api.js';
import type { FacadeRepositoryDto, FacadeSnapshot, FacadeStateRequest, FacadeWriteRequest, FacadeWriteResult } from './facade-protocol.js';
import { GitFacadeCommands } from './facade-protocol.js';
import {
    isBinary, logArgs, parseConfigList, parseLog, parseLsFilesStage, parseLsTree, parseNameStatus, parseRefs, refQueryArgs, splitRemoteRef
} from './facade-parsers.js';
import type { NameStatusEntry } from './facade-parsers.js';
import { deepestRoot, isEqualOrInside, joinRepoPath, toRepoRelative, trimSlash } from './facade-paths.js';
import { GIT_URI_SCHEME, gitUriQuery, parseGitUriQuery, revisionSpec } from './git-uri.js';
import { groupChanges, isRenameStatus } from './status-mapping.js';
import type { MappedChange } from './status-mapping.js';

/**
 * The `vscode.git` API v1 served by the facade extension. Everything that touches VS Code goes through
 * FacadeHost (the extension passes the real `vscode` objects; unit tests pass fakes), so this is plain logic:
 *   - state (repositories, HEAD, changes, remotes) comes from our frontend: FacadeSnapshot via GET_STATE once,
 *     then DID_CHANGE pushes (applySnapshot);
 *   - reads run the system git in the plugin host (host.runGit), like VS Code's own extension;
 *   - writes GitServer implements go to the frontend (WRITE) and through GitService's queue and Console;
 *     the few index / config writes it has no method for (unstage, apply, config, remotes, tag delete,
 *     upstream) run git directly — the watcher picks them up.
 */

export interface FacadeEmitter<T> {
    readonly event: FacadeEvent<T>;
    fire(value: T): void;
    dispose(): void;
}

export interface FacadeGitResult {
    readonly code: number;
    readonly stdout: Uint8Array;
    readonly stderr: string;
}

export interface FacadeHost {
    /** Absolute path of the git binary (VS Code's `git.path`). */
    readonly gitPath: string;
    fileUri(fsPath: string): FacadeUri;
    createEmitter<T>(): FacadeEmitter<T>;
    executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined>;
    runGit(cwd: string, args: readonly string[], options?: { readonly input?: string }): Promise<FacadeGitResult>;
}

/** Like VS Code's GitError: callers look at stderr / exitCode. */
export class FacadeGitError extends Error {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number | undefined;
    readonly gitErrorCode: string | undefined = undefined;
    readonly gitCommand: string | undefined;

    constructor(message: string, details: { stdout?: string; stderr?: string; exitCode?: number; command?: string } = {}) {
        super(message);
        this.name = 'GitError';
        this.stdout = details.stdout ?? '';
        this.stderr = details.stderr ?? '';
        this.exitCode = details.exitCode;
        this.gitCommand = details.command;
    }
}

const decoder = new TextDecoder('utf-8');

export function decodeText(bytes: Uint8Array): string {
    return decoder.decode(bytes);
}

function noopDisposable(): FacadeDisposable {
    return { dispose: () => undefined };
}

function sameHead(a: Branch | undefined, b: Branch | undefined): boolean {
    return a?.name === b?.name && a?.commit === b?.commit && a?.ahead === b?.ahead && a?.behind === b?.behind
        && a?.upstream?.remote === b?.upstream?.remote && a?.upstream?.name === b?.upstream?.name;
}

/** HEAD as VS Code describes it: a branch (with upstream), or the commit of a detached HEAD. */
export function headOf(dto: FacadeRepositoryDto): Branch | undefined {
    const branch = dto.branch;
    if (!branch) {
        return undefined;
    }
    if (branch.detached || branch.head === undefined) {
        return branch.oid !== undefined ? { type: RefType.Head, commit: branch.oid } : { type: RefType.Head };
    }
    const head: Branch = branch.oid !== undefined
        ? { type: RefType.Head, name: branch.head, commit: branch.oid, ahead: branch.ahead, behind: branch.behind }
        : { type: RefType.Head, name: branch.head, ahead: branch.ahead, behind: branch.behind };
    if (branch.upstream) {
        return { ...head, upstream: splitRemoteRef(branch.upstream, dto.remotes.map(remote => remote.name)) };
    }
    return head;
}

export class FacadeRepository implements Repository {

    readonly rootUri: FacadeUri;
    readonly inputBox: InputBox = { value: '' };
    readonly state: RepositoryState;
    readonly ui: RepositoryUIState;

    protected dto: FacadeRepositoryDto;
    protected head: Branch | undefined;
    /** Change lists are built on first read after an update (a big status costs nothing if nobody reads it). */
    protected groupsCache: { merge: Change[]; index: Change[]; workingTree: Change[] } | undefined;
    protected remotesValue: Remote[] = [];
    protected submodulesValue: Submodule[] = [];
    protected rebaseCommitValue: Commit | undefined;
    protected selectedValue = false;
    /** Refs are read lazily: on the first `state.refs`, then again whenever refsVersion changes. */
    protected refsValue: Ref[] | undefined;
    protected refsLoading: Promise<void> | undefined;
    protected refsLoadedVersion = -1;

    protected readonly onDidChangeEmitter: FacadeEmitter<void>;
    protected readonly onDidChangeUiEmitter: FacadeEmitter<void>;
    protected readonly onDidCommitEmitter: FacadeEmitter<void>;
    protected readonly onDidCheckoutEmitter: FacadeEmitter<void>;
    readonly onDidCommit: FacadeEvent<void>;
    readonly onDidCheckout: FacadeEvent<void>;

    constructor(protected readonly api: GitFacadeApi, dto: FacadeRepositoryDto) {
        const host = api.host;
        this.rootUri = host.fileUri(dto.root);
        this.onDidChangeEmitter = host.createEmitter<void>();
        this.onDidChangeUiEmitter = host.createEmitter<void>();
        this.onDidCommitEmitter = host.createEmitter<void>();
        this.onDidCheckoutEmitter = host.createEmitter<void>();
        this.onDidCommit = this.onDidCommitEmitter.event;
        this.onDidCheckout = this.onDidCheckoutEmitter.event;
        this.dto = dto;
        const self = this;
        this.state = {
            get HEAD() { return self.head; },
            get refs() { return self.refs(); },
            get remotes() { return self.remotesValue; },
            get submodules() { return self.submodulesValue; },
            get rebaseCommit() { return self.rebaseCommitValue; },
            get mergeChanges() { return self.groups.merge; },
            get indexChanges() { return self.groups.index; },
            get workingTreeChanges() { return self.groups.workingTree; },
            get untrackedChanges() { return []; },
            onDidChange: this.onDidChangeEmitter.event
        };
        this.ui = {
            get selected() { return self.selectedValue; },
            onDidChange: this.onDidChangeUiEmitter.event
        };
        this.update(dto, [], false);
    }

    get root(): string {
        return this.dto.root;
    }

    get kind(): FacadeRepositoryDto['kind'] {
        return this.dto.kind;
    }

    /** New state from the frontend. Fires state.onDidChange (and onDidCommit / onDidCheckout) when `notify`. */
    update(dto: FacadeRepositoryDto, submodules: Submodule[], notify = true): void {
        // Snapshots arrive in the order the frontend built them (one RPC channel): the last one wins.
        const previous = this.dto;
        this.dto = dto;
        const oldHead = this.head;
        this.head = headOf(this.dto);
        this.remotesValue = dto.remotes.map(remote => ({ name: remote.name, fetchUrl: remote.fetchUrl, pushUrl: remote.pushUrl, isReadOnly: false }));
        this.submodulesValue = submodules;
        this.groupsCache = undefined;
        if (dto.operation !== 'rebase') {
            this.rebaseCommitValue = undefined;
        } else if (previous.operation !== 'rebase' || !notify) {
            this.loadRebaseCommit();
        }
        if (this.refsValue !== undefined && dto.refsVersion !== this.refsLoadedVersion) {
            this.loadRefs();
        }
        if (!notify) {
            return;
        }
        if (oldHead && this.head && !sameHead(oldHead, this.head)) {
            if (oldHead.name !== this.head.name) {
                this.onDidCheckoutEmitter.fire();
            } else if (oldHead.commit !== undefined && oldHead.commit !== this.head.commit) {
                this.onDidCommitEmitter.fire();
            }
        }
        this.onDidChangeEmitter.fire();
    }

    protected get groups(): { merge: Change[]; index: Change[]; workingTree: Change[] } {
        if (!this.groupsCache) {
            const groups = groupChanges(this.dto.changes);
            this.groupsCache = {
                merge: groups.merge.map(change => this.toChange(change)),
                index: groups.index.map(change => this.toChange(change)),
                workingTree: groups.workingTree.map(change => this.toChange(change))
            };
        }
        return this.groupsCache;
    }

    setSubmodules(submodules: Submodule[]): void {
        this.submodulesValue = submodules;
    }

    setSelected(selected: boolean): void {
        if (this.selectedValue !== selected) {
            this.selectedValue = selected;
            this.onDidChangeUiEmitter.fire();
        }
    }

    dispose(): void {
        this.onDidChangeEmitter.dispose();
        this.onDidChangeUiEmitter.dispose();
        this.onDidCommitEmitter.dispose();
        this.onDidCheckoutEmitter.dispose();
    }

    protected toChange(change: MappedChange | NameStatusEntry): Change {
        const uri = this.api.host.fileUri(joinRepoPath(this.root, change.path));
        if (change.origPath !== undefined) {
            const originalUri = this.api.host.fileUri(joinRepoPath(this.root, change.origPath));
            return { uri, originalUri, renameUri: uri, status: change.status };
        }
        return { uri, originalUri: uri, renameUri: isRenameStatus(change.status) ? uri : undefined, status: change.status };
    }

    protected refs(): Ref[] {
        if (this.refsValue === undefined) {
            this.loadRefs();
            return [];
        }
        return this.refsValue;
    }

    protected loadRefs(): void {
        if (this.refsLoading) {
            return;
        }
        const version = this.dto.refsVersion;
        this.refsLoading = this.getRefs({}).then(refs => {
            this.refsValue = refs;
            this.refsLoadedVersion = version;
        }, () => {
            this.refsValue = this.refsValue ?? [];
            this.refsLoadedVersion = version;
        }).finally(() => {
            this.refsLoading = undefined;
            if (this.dto.refsVersion !== this.refsLoadedVersion) {
                this.loadRefs();
            } else {
                this.onDidChangeEmitter.fire();
            }
        });
    }

    protected loadRebaseCommit(): void {
        this.getCommit('REBASE_HEAD').then(commit => {
            if (this.dto.operation === 'rebase') {
                this.rebaseCommitValue = commit;
                this.onDidChangeEmitter.fire();
            }
        }, () => undefined);
    }

    // -----------------------------------------------------------------------------------------------------
    // git helpers

    protected relative(path: string): string {
        const relative = toRepoRelative(this.root, path);
        if (relative === undefined) {
            throw new FacadeGitError(`'${path}' is outside the repository '${this.root}'`);
        }
        return relative;
    }

    protected async exec(args: readonly string[], input?: string): Promise<{ stdout: Uint8Array; text: string }> {
        const result = await this.api.host.runGit(this.root, args, input !== undefined ? { input } : undefined);
        const text = decodeText(result.stdout);
        if (result.code !== 0) {
            throw new FacadeGitError(result.stderr.trim() || `git ${args[0]} failed with exit code ${result.code}`,
                { stdout: text, stderr: result.stderr, exitCode: result.code, command: args[0] });
        }
        return { stdout: result.stdout, text };
    }

    protected async text(args: readonly string[], input?: string): Promise<string> {
        return (await this.exec(args, input)).text;
    }

    protected async changes(args: readonly string[]): Promise<Change[]> {
        const result = await this.api.host.runGit(this.root, args);
        // VS Code returns no changes when the diff fails (unknown ref, empty repository).
        return result.code === 0 ? parseNameStatus(decodeText(result.stdout)).map(entry => this.toChange(entry)) : [];
    }

    protected async write(request: FacadeWriteRequest): Promise<void> {
        const result = await this.api.host.executeCommand<FacadeWriteResult>(GitFacadeCommands.WRITE, request);
        if (result?.state) {
            this.api.applyRepository(result.state);
        }
        if (!result?.ok) {
            throw new FacadeGitError(result?.error ?? `git ${request.op} failed`, { stderr: result?.error, command: request.op });
        }
    }

    /** After a direct git write the frontend re-reads this repository (remotes included). */
    protected async refreshFromFrontend(reloadRemotes: boolean): Promise<void> {
        await this.api.refresh({ roots: [this.root], reloadRemotes });
    }

    // -----------------------------------------------------------------------------------------------------
    // Config

    async getConfigs(): Promise<{ key: string; value: string }[]> {
        return parseConfigList(await this.text(['config', '-l', '-z']));
    }

    async getConfig(key: string): Promise<string> {
        return (await this.text(['config', '--local', '--get', key])).trim();
    }

    async setConfig(key: string, value: string): Promise<string> {
        return (await this.text(['config', '--local', key, value])).trim();
    }

    async unsetConfig(key: string): Promise<string> {
        return (await this.text(['config', '--local', '--unset', key])).trim();
    }

    async getGlobalConfig(key: string): Promise<string> {
        return (await this.text(['config', '--global', '--get', key])).trim();
    }

    // -----------------------------------------------------------------------------------------------------
    // Objects

    async getObjectDetails(treeish: string, path: string): Promise<{ mode: string; object: string; size: number }> {
        const relative = this.relative(path);
        if (!treeish || treeish === '~') {
            const staged = parseLsFilesStage(await this.text(['ls-files', '--stage', '--', relative]));
            if (!staged) {
                throw new FacadeGitError(`'${relative}' is not in the index`);
            }
            const size = Number((await this.text(['cat-file', '-s', staged.object])).trim());
            return { mode: staged.mode, object: staged.object, size };
        }
        const details = parseLsTree(await this.text(['ls-tree', '-l', treeish, '--', relative]));
        if (!details) {
            throw new FacadeGitError(`'${relative}' does not exist in '${treeish}'`);
        }
        return details;
    }

    async detectObjectType(object: string): Promise<{ mimetype: string; encoding?: string }> {
        const { stdout } = await this.exec(['cat-file', '-p', object]);
        return isBinary(stdout) ? { mimetype: 'application/octet-stream' } : { mimetype: 'text/plain' };
    }

    async buffer(ref: string, path: string): Promise<Uint8Array> {
        return (await this.exec(['show', revisionSpec(ref, this.relative(path))])).stdout;
    }

    async show(ref: string, path: string): Promise<string> {
        return this.text(['show', revisionSpec(ref, this.relative(path))]);
    }

    async getCommit(ref: string): Promise<Commit> {
        const [commit] = parseLog(await this.text(logArgs({ maxEntries: 1, range: ref })));
        if (!commit) {
            throw new FacadeGitError(`Unknown commit '${ref}'`);
        }
        return commit;
    }

    async hashObject(data: string): Promise<string> {
        return (await this.text(['hash-object', '-w', '--stdin'], data)).trim();
    }

    // -----------------------------------------------------------------------------------------------------
    // Index and working tree

    async add(paths: string[]): Promise<void> {
        await this.write({ op: 'add', repo: this.root, paths: paths.map(path => this.relative(path)) });
    }

    /** Unstage (VS Code: `git reset -q HEAD -- paths`). */
    async revert(paths: string[]): Promise<void> {
        if (paths.length === 0) {
            return;
        }
        await this.text(['reset', '-q', 'HEAD', '--', ...paths.map(path => this.relative(path))]);
    }

    async clean(paths: string[]): Promise<void> {
        await this.write({ op: 'clean', repo: this.root, paths: paths.map(path => this.relative(path)) });
    }

    async apply(patch: string, reverse?: boolean): Promise<void> {
        await this.text(reverse ? ['apply', '-R', '--', patch] : ['apply', '--', patch]);
    }

    // -----------------------------------------------------------------------------------------------------
    // Diffs (same git commands as VS Code's extension, including its naming quirks: diffWithHEAD compares
    // the working tree with the index)

    async diff(cached?: boolean): Promise<string> {
        return this.text(cached ? ['diff', '--cached'] : ['diff']);
    }

    diffWithHEAD(): Promise<Change[]>;
    diffWithHEAD(path: string): Promise<string>;
    async diffWithHEAD(path?: string): Promise<string | Change[]> {
        return path === undefined ? this.changes(['diff', '--name-status', '-z', '--diff-filter=ADMR'])
            : this.text(['diff', '--', this.relative(path)]);
    }

    diffWith(ref: string): Promise<Change[]>;
    diffWith(ref: string, path: string): Promise<string>;
    async diffWith(ref: string, path?: string): Promise<string | Change[]> {
        return path === undefined ? this.changes(['diff', '--name-status', '-z', '--diff-filter=ADMR', ref])
            : this.text(['diff', ref, '--', this.relative(path)]);
    }

    diffIndexWithHEAD(): Promise<Change[]>;
    diffIndexWithHEAD(path: string): Promise<string>;
    async diffIndexWithHEAD(path?: string): Promise<string | Change[]> {
        return path === undefined ? this.changes(['diff', '--name-status', '-z', '--diff-filter=ADMR', '--cached'])
            : this.text(['diff', '--cached', '--', this.relative(path)]);
    }

    diffIndexWith(ref: string): Promise<Change[]>;
    diffIndexWith(ref: string, path: string): Promise<string>;
    async diffIndexWith(ref: string, path?: string): Promise<string | Change[]> {
        return path === undefined ? this.changes(['diff', '--name-status', '-z', '--diff-filter=ADMR', '--cached', ref])
            : this.text(['diff', '--cached', ref, '--', this.relative(path)]);
    }

    async diffBlobs(object1: string, object2: string): Promise<string> {
        return this.text(['diff', object1, object2]);
    }

    diffBetween(ref1: string, ref2: string): Promise<Change[]>;
    diffBetween(ref1: string, ref2: string, path: string): Promise<string>;
    async diffBetween(ref1: string, ref2: string, path?: string): Promise<string | Change[]> {
        const range = `${ref1}...${ref2}`;
        return path === undefined ? this.changes(['diff', '--name-status', '-z', '--diff-filter=ADMR', range])
            : this.text(['diff', range, '--', this.relative(path)]);
    }

    // -----------------------------------------------------------------------------------------------------
    // Branches and refs

    async createBranch(name: string, checkout: boolean, ref?: string): Promise<void> {
        await this.write(ref !== undefined ? { op: 'createBranch', repo: this.root, name, checkout, ref } : { op: 'createBranch', repo: this.root, name, checkout });
    }

    async deleteBranch(name: string, force?: boolean): Promise<void> {
        await this.write({ op: 'deleteBranch', repo: this.root, name, force: !!force });
    }

    async getBranch(name: string): Promise<Branch> {
        if (name === 'HEAD') {
            if (!this.head) {
                throw new FacadeGitError('No HEAD');
            }
            return this.head;
        }
        const refs = await this.getRefs({ pattern: [`refs/heads/${name}`, `refs/remotes/${name}`] });
        const branch = refs.find(ref => ref.type === RefType.Head && ref.name === name)
            ?? refs.find(ref => ref.type === RefType.RemoteHead && ref.name === name);
        if (!branch) {
            throw new FacadeGitError(`No such branch: ${name}`);
        }
        return branch;
    }

    async getBranches(query: BranchQuery): Promise<Ref[]> {
        return this.getRefs({ ...query, pattern: query.pattern ?? (query.remote ? ['refs/heads', 'refs/remotes'] : ['refs/heads']) });
    }

    async getBranchBase(ref: string): Promise<Branch | undefined> {
        try {
            const branch = await this.getBranch(ref);
            return branch.upstream ? await this.getBranch(`${branch.upstream.remote}/${branch.upstream.name}`) : undefined;
        } catch {
            return undefined;
        }
    }

    async setBranchUpstream(name: string, upstream: string): Promise<void> {
        await this.text(['branch', '--set-upstream-to', upstream, name]);
        await this.refreshFromFrontend(false);
    }

    async getRefs(query: RefQuery): Promise<Ref[]> {
        const args = refQueryArgs(query, ['refs/heads', 'refs/remotes', 'refs/tags']);
        return parseRefs(await this.text(args), this.remotesValue.map(remote => remote.name));
    }

    async getMergeBase(ref1: string, ref2: string): Promise<string | undefined> {
        const result = await this.api.host.runGit(this.root, ['merge-base', ref1, ref2]);
        const oid = decodeText(result.stdout).trim();
        return result.code === 0 && oid ? oid : undefined;
    }

    async checkIgnore(paths: string[]): Promise<Set<string>> {
        if (paths.length === 0) {
            return new Set();
        }
        const result = await this.api.host.runGit(this.root, ['check-ignore', '-z', '--stdin'], { input: paths.join('\0') });
        if (result.code !== 0 && result.code !== 1) {
            throw new FacadeGitError(result.stderr.trim() || 'git check-ignore failed', { stderr: result.stderr, exitCode: result.code, command: 'check-ignore' });
        }
        return new Set(decodeText(result.stdout).split('\0').filter(path => path.length > 0));
    }

    async tag(name: string, message: string, ref?: string): Promise<void> {
        await this.write(message ? { op: 'tag', repo: this.root, name, ref: ref ?? 'HEAD', message } : { op: 'tag', repo: this.root, name, ref: ref ?? 'HEAD' });
    }

    async deleteTag(name: string): Promise<void> {
        await this.text(['tag', '-d', name]);
    }

    // -----------------------------------------------------------------------------------------------------
    // Operations

    async status(): Promise<void> {
        await this.write({ op: 'status', repo: this.root });
    }

    async checkout(treeish: string): Promise<void> {
        await this.write({ op: 'checkout', repo: this.root, ref: treeish });
    }

    async addRemote(name: string, url: string): Promise<void> {
        await this.text(['remote', 'add', name, url]);
        await this.refreshFromFrontend(true);
    }

    async removeRemote(name: string): Promise<void> {
        await this.text(['remote', 'remove', name]);
        await this.refreshFromFrontend(true);
    }

    async renameRemote(name: string, newName: string): Promise<void> {
        await this.text(['remote', 'rename', name, newName]);
        await this.refreshFromFrontend(true);
    }

    fetch(options?: FetchOptions): Promise<void>;
    fetch(remote?: string, ref?: string, depth?: number): Promise<void>;
    /** Always `git fetch --all --prune` through GitService (the arguments narrow nothing). */
    async fetch(): Promise<void> {
        await this.write({ op: 'fetch', repo: this.root });
    }

    async pull(): Promise<void> {
        await this.write({ op: 'pull', repo: this.root });
    }

    async push(remoteName?: string, branchName?: string, setUpstream?: boolean, force?: ForcePushMode): Promise<void> {
        await this.write({
            op: 'push', repo: this.root,
            ...(remoteName !== undefined ? { remote: remoteName } : {}),
            ...(branchName !== undefined ? { branch: branchName } : {}),
            ...(setUpstream !== undefined ? { setUpstream } : {}),
            force: force !== undefined
        });
    }

    async blame(path: string): Promise<string> {
        return this.text(['blame', '--', this.relative(path)]);
    }

    async log(options?: LogOptions): Promise<Commit[]> {
        const path = options?.path !== undefined ? this.relative(options.path) : undefined;
        const result = await this.api.host.runGit(this.root, logArgs({ ...options, ...(path !== undefined ? { path } : {}) }));
        // An empty repository has no log: VS Code returns [] then.
        return result.code === 0 ? parseLog(decodeText(result.stdout)) : [];
    }

    async commit(message: string, opts?: CommitOptions): Promise<void> {
        await this.write({
            op: 'commit', repo: this.root, message,
            ...(opts?.all !== undefined ? { all: opts.all } : {}),
            ...(opts?.amend !== undefined ? { amend: opts.amend } : {}),
            ...(opts?.noVerify !== undefined ? { noVerify: opts.noVerify } : {})
        });
    }

    async merge(ref: string): Promise<void> {
        await this.write({ op: 'merge', repo: this.root, ref });
    }

    async mergeAbort(): Promise<void> {
        await this.write({ op: 'mergeAbort', repo: this.root });
    }

    async rebase(branch: string): Promise<void> {
        await this.write({ op: 'rebase', repo: this.root, onto: branch });
    }

    async createStash(options?: StashOptions): Promise<void> {
        await this.write({
            op: 'stash', repo: this.root, includeUntracked: !!options?.includeUntracked,
            ...(options?.message ? { message: options.message } : {})
        });
    }

    async applyStash(index?: number): Promise<void> {
        await this.write({ op: 'unstash', repo: this.root, index: index ?? 0, pop: false });
    }

    async popStash(index?: number): Promise<void> {
        await this.write({ op: 'unstash', repo: this.root, index: index ?? 0, pop: true });
    }

    async dropStash(index?: number): Promise<void> {
        await this.write({ op: 'dropStash', repo: this.root, index: index ?? 0 });
    }
}

export class GitFacadeApi implements API {

    protected apiState: APIState = 'uninitialized';
    protected readonly repos = new Map<string, FacadeRepository>();
    protected order: string[] = [];
    protected initializing: Promise<void> | undefined;

    protected readonly onDidChangeStateEmitter: FacadeEmitter<APIState>;
    protected readonly onDidPublishEmitter: FacadeEmitter<PublishEvent>;
    protected readonly onDidOpenRepositoryEmitter: FacadeEmitter<Repository>;
    protected readonly onDidCloseRepositoryEmitter: FacadeEmitter<Repository>;
    readonly onDidChangeState: FacadeEvent<APIState>;
    readonly onDidPublish: FacadeEvent<PublishEvent>;
    readonly onDidOpenRepository: FacadeEvent<Repository>;
    readonly onDidCloseRepository: FacadeEvent<Repository>;

    constructor(readonly host: FacadeHost) {
        this.onDidChangeStateEmitter = host.createEmitter<APIState>();
        this.onDidPublishEmitter = host.createEmitter<PublishEvent>();
        this.onDidOpenRepositoryEmitter = host.createEmitter<Repository>();
        this.onDidCloseRepositoryEmitter = host.createEmitter<Repository>();
        this.onDidChangeState = this.onDidChangeStateEmitter.event;
        this.onDidPublish = this.onDidPublishEmitter.event;
        this.onDidOpenRepository = this.onDidOpenRepositoryEmitter.event;
        this.onDidCloseRepository = this.onDidCloseRepositoryEmitter.event;
    }

    get state(): APIState {
        return this.apiState;
    }

    get git(): Git {
        return { path: this.host.gitPath };
    }

    get repositories(): Repository[] {
        return this.facadeRepositories;
    }

    get facadeRepositories(): FacadeRepository[] {
        return this.order.map(root => this.repos.get(root)).filter((repo): repo is FacadeRepository => repo !== undefined);
    }

    /** Loads the state from the frontend once; 'initialized' even if that failed (then without repositories). */
    initialize(): Promise<void> {
        if (!this.initializing) {
            this.initializing = this.refresh({}).catch(error => {
                console.error('[vscode.git facade] Could not get the git state from Forge:', error);
            }).then(() => {
                this.apiState = 'initialized';
                this.onDidChangeStateEmitter.fire('initialized');
            });
        }
        return this.initializing;
    }

    /** GET_STATE and apply it. With `roots` only those repositories are updated. */
    async refresh(request: FacadeStateRequest): Promise<void> {
        const snapshot = await this.host.executeCommand<FacadeSnapshot>(GitFacadeCommands.GET_STATE, request);
        if (snapshot) {
            this.applySnapshot(snapshot);
        }
    }

    /** A FacadeSnapshot from the frontend: opens / closes repositories and updates the listed ones. */
    applySnapshot(snapshot: FacadeSnapshot): void {
        const roots = snapshot.roots.map(trimSlash);
        const byRoot = new Map(snapshot.repositories.map(dto => [trimSlash(dto.root), dto] as const));
        const closed = this.order.filter(root => !roots.includes(root));
        this.order = roots.filter(root => this.repos.has(root) || byRoot.has(root));
        const opened: FacadeRepository[] = [];
        const updated: { repo: FacadeRepository; dto: FacadeRepositoryDto }[] = [];
        for (const root of this.order) {
            const dto = byRoot.get(root);
            const existing = this.repos.get(root);
            if (!existing && dto) {
                const repo = new FacadeRepository(this, { ...dto, root });
                this.repos.set(root, repo);
                opened.push(repo);
            } else if (existing && dto) {
                updated.push({ repo: existing, dto: { ...dto, root } });
            }
        }
        for (const root of closed) {
            const repo = this.repos.get(root);
            this.repos.delete(root);
            if (repo) {
                this.onDidCloseRepositoryEmitter.fire(repo);
                repo.dispose();
            }
        }
        // Submodules and selection depend on the whole set: recompute them for everything.
        const repositories = this.facadeRepositories;
        for (const repo of repositories) {
            const update = updated.find(entry => entry.repo === repo);
            if (update) {
                repo.update(update.dto, this.submodulesOf(repo.root));
            } else {
                repo.setSubmodules(this.submodulesOf(repo.root));
            }
            repo.setSelected(repo === repositories[0]);
        }
        for (const repo of opened) {
            this.onDidOpenRepositoryEmitter.fire(repo);
        }
    }

    /** One repository's new state (the answer of a write). */
    applyRepository(dto: FacadeRepositoryDto): void {
        const root = trimSlash(dto.root);
        const repo = this.repos.get(root);
        if (repo) {
            repo.update({ ...dto, root }, this.submodulesOf(root));
        }
    }

    protected submodulesOf(root: string): Submodule[] {
        const result: Submodule[] = [];
        for (const repo of this.repos.values()) {
            if (repo.kind === 'submodule' && repo.root !== root && deepestRoot([...this.repos.keys()].filter(r => r !== repo.root), repo.root) === root) {
                const path = toRepoRelative(root, repo.root) ?? repo.root;
                result.push({ name: path, path, url: '' });
            }
        }
        return result;
    }

    /** The repository of a file: deepest root containing it (`git:` URIs: the file of the query). */
    repositoryOfPath(path: string): FacadeRepository | undefined {
        const root = deepestRoot(this.order, path);
        return root !== undefined ? this.repos.get(root) : undefined;
    }

    protected pathOf(uri: FacadeUri | string): string | undefined {
        if (typeof uri === 'string') {
            return uri;
        }
        if (uri.scheme === 'file') {
            return uri.fsPath;
        }
        if (uri.scheme === GIT_URI_SCHEME) {
            return parseGitUriQuery(uri.query)?.path;
        }
        return undefined;
    }

    toGitUri(uri: FacadeUri, ref: string): FacadeUri {
        return uri.with({ scheme: GIT_URI_SCHEME, path: uri.path, query: gitUriQuery(uri.fsPath, ref) });
    }

    getRepository(uri: FacadeUri): Repository | null {
        const path = this.pathOf(uri);
        return (path !== undefined ? this.repositoryOfPath(path) : undefined) ?? null;
    }

    async getRepositoryRoot(uri: FacadeUri): Promise<FacadeUri | null> {
        const path = this.pathOf(uri);
        if (path === undefined) {
            return null;
        }
        const known = this.repositoryOfPath(path);
        if (known) {
            return known.rootUri;
        }
        for (const cwd of [path, path.substring(0, path.lastIndexOf('/')) || '/']) {
            try {
                const result = await this.host.runGit(cwd, ['rev-parse', '--show-toplevel']);
                const root = decodeText(result.stdout).trim();
                if (result.code === 0 && root) {
                    return this.host.fileUri(root);
                }
            } catch {
                // Not a directory: try its parent.
            }
        }
        return null;
    }

    /**
     * `git init`; the repository becomes available once GitService noticed it (the project root and folders
     * inside it are watched). null if it does not show up within `timeoutMs`.
     */
    async init(root: FacadeUri, options?: InitOptions, timeoutMs = 5000): Promise<Repository | null> {
        const args = options?.defaultBranch ? ['init', '-b', options.defaultBranch] : ['init'];
        const result = await this.host.runGit(root.fsPath, args);
        if (result.code !== 0) {
            throw new FacadeGitError(result.stderr.trim() || 'git init failed', { stderr: result.stderr, exitCode: result.code, command: 'init' });
        }
        return this.waitForRepository(trimSlash(root.fsPath), timeoutMs);
    }

    async openRepository(root: FacadeUri): Promise<Repository | null> {
        const path = this.pathOf(root);
        return path !== undefined ? this.repos.get(trimSlash(path)) ?? null : null;
    }

    protected waitForRepository(root: string, timeoutMs: number): Promise<Repository | null> {
        const existing = this.repos.get(root);
        if (existing) {
            return Promise.resolve(existing);
        }
        return new Promise(resolve => {
            const listener = this.onDidOpenRepository(repo => {
                if (repo instanceof FacadeRepository && repo.root === root) {
                    clearTimeout(timer);
                    listener.dispose();
                    resolve(repo);
                }
            });
            const timer = setTimeout(() => {
                listener.dispose();
                resolve(this.repos.get(root) ?? null);
            }, timeoutMs);
        });
    }

    registerRemoteSourcePublisher(): FacadeDisposable {
        return noopDisposable();
    }

    registerRemoteSourceProvider(): FacadeDisposable {
        return noopDisposable();
    }

    registerCredentialsProvider(): FacadeDisposable {
        return noopDisposable();
    }

    registerPostCommitCommandsProvider(): FacadeDisposable {
        return noopDisposable();
    }

    registerPushErrorHandler(): FacadeDisposable {
        return noopDisposable();
    }

    registerBranchProtectionProvider(): FacadeDisposable {
        return noopDisposable();
    }

    // -----------------------------------------------------------------------------------------------------
    // `git:` file system provider

    protected async locate(uri: FacadeUri): Promise<{ root: string; spec: string } | undefined> {
        const params = parseGitUriQuery(uri.query);
        if (!params) {
            return undefined;
        }
        let root = this.repositoryOfPath(params.path)?.root;
        if (root === undefined) {
            root = (await this.getRepositoryRoot(this.host.fileUri(params.path)))?.fsPath;
        }
        if (root === undefined || !isEqualOrInside(params.path, root)) {
            return undefined;
        }
        const relative = toRepoRelative(root, params.path);
        return relative !== undefined ? { root, spec: revisionSpec(params.ref, relative) } : undefined;
    }

    /** Content of a `git:` URI; empty when the file does not exist in that revision (as VS Code does). */
    async readGitUri(uri: FacadeUri): Promise<Uint8Array> {
        const location = await this.locate(uri);
        if (!location) {
            return new Uint8Array(0);
        }
        const result = await this.host.runGit(location.root, ['show', location.spec]);
        return result.code === 0 ? result.stdout : new Uint8Array(0);
    }

    async gitUriSize(uri: FacadeUri): Promise<number> {
        const location = await this.locate(uri);
        if (!location) {
            return 0;
        }
        const result = await this.host.runGit(location.root, ['cat-file', '-s', location.spec]);
        const size = Number(decodeText(result.stdout).trim());
        return result.code === 0 && Number.isFinite(size) ? size : 0;
    }

    /** One line per repository, for «Git Facade: Show Repositories». */
    describe(): string {
        const repositories = this.facadeRepositories;
        if (this.apiState !== 'initialized') {
            return 'not initialized';
        }
        const lines = repositories.map(repo => {
            const head = repo.state.HEAD;
            const name = head?.name ?? (head?.commit ? head.commit.substring(0, 8) : 'no HEAD');
            const changes = repo.state.indexChanges.length + repo.state.workingTreeChanges.length + repo.state.mergeChanges.length;
            return `${repo.root} [${name}, ${changes} ${changes === 1 ? 'change' : 'changes'}]`;
        });
        return `${repositories.length} ${repositories.length === 1 ? 'repository' : 'repositories'}${lines.length > 0 ? ': ' : ''}${lines.join('; ')}`;
    }
}
