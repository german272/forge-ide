/**
 * The public API of VS Code's built-in git extension, version 1 (`vscode.git` → `exports.getAPI(1)`, see
 * extensions/git/src/api/git.d.ts in VS Code), as served by our facade. Enum values match VS Code's
 * numbers exactly: plugins (GitLens and others) compare them with their own copies of the const enums.
 *
 * The VS Code types `Uri`, `Event` and `Disposable` are replaced by the structural minimum the facade needs,
 * so this file (and the facade logic) stays free of the `vscode` module and is unit-tested in plain mocha.
 * At runtime the extension passes real `vscode.Uri` / `vscode.EventEmitter` objects through FacadeHost.
 */

export interface FacadeDisposable {
    dispose(): unknown;
}

export type FacadeEvent<T> = (listener: (e: T) => unknown, thisArgs?: unknown, disposables?: FacadeDisposable[]) => FacadeDisposable;

export interface FacadeUri {
    readonly scheme: string;
    readonly path: string;
    readonly query: string;
    readonly fsPath: string;
    with(change: { scheme?: string; path?: string; query?: string }): FacadeUri;
    toString(): string;
}

export interface Git {
    readonly path: string;
}

export interface InputBox {
    value: string;
}

export const ForcePushMode = {
    Force: 0,
    ForceWithLease: 1,
    ForceWithLeaseIfIncludes: 2
} as const;
export type ForcePushMode = typeof ForcePushMode[keyof typeof ForcePushMode];

export const RefType = {
    Head: 0,
    RemoteHead: 1,
    Tag: 2
} as const;
export type RefType = typeof RefType[keyof typeof RefType];

export interface Ref {
    readonly type: RefType;
    readonly name?: string;
    readonly commit?: string;
    readonly remote?: string;
}

export interface UpstreamRef {
    readonly remote: string;
    readonly name: string;
    readonly commit?: string;
}

export interface Branch extends Ref {
    readonly upstream?: UpstreamRef;
    readonly ahead?: number;
    readonly behind?: number;
}

export interface CommitShortStat {
    readonly files: number;
    readonly insertions: number;
    readonly deletions: number;
}

export interface Commit {
    readonly hash: string;
    readonly message: string;
    readonly parents: string[];
    readonly authorDate?: Date;
    readonly authorName?: string;
    readonly authorEmail?: string;
    readonly commitDate?: Date;
    readonly shortStat?: CommitShortStat;
    readonly refNames?: string[];
}

export interface Submodule {
    readonly name: string;
    readonly path: string;
    readonly url: string;
}

export interface Remote {
    readonly name: string;
    readonly fetchUrl?: string;
    readonly pushUrl?: string;
    readonly isReadOnly: boolean;
}

export const Status = {
    INDEX_MODIFIED: 0,
    INDEX_ADDED: 1,
    INDEX_DELETED: 2,
    INDEX_RENAMED: 3,
    INDEX_COPIED: 4,
    MODIFIED: 5,
    DELETED: 6,
    UNTRACKED: 7,
    IGNORED: 8,
    INTENT_TO_ADD: 9,
    INTENT_TO_RENAME: 10,
    TYPE_CHANGED: 11,
    ADDED_BY_US: 12,
    ADDED_BY_THEM: 13,
    DELETED_BY_US: 14,
    DELETED_BY_THEM: 15,
    BOTH_ADDED: 16,
    BOTH_DELETED: 17,
    BOTH_MODIFIED: 18
} as const;
export type Status = typeof Status[keyof typeof Status];

export interface Change {
    /** The file now (the new path of a rename). */
    readonly uri: FacadeUri;
    /** The file before (the old path of a rename, else the same as uri). */
    readonly originalUri: FacadeUri;
    readonly renameUri: FacadeUri | undefined;
    readonly status: Status;
}

export interface RepositoryState {
    readonly HEAD: Branch | undefined;
    readonly refs: Ref[];
    readonly remotes: Remote[];
    readonly submodules: Submodule[];
    readonly rebaseCommit: Commit | undefined;
    readonly mergeChanges: Change[];
    readonly indexChanges: Change[];
    readonly workingTreeChanges: Change[];
    readonly untrackedChanges: Change[];
    readonly onDidChange: FacadeEvent<void>;
}

export interface RepositoryUIState {
    readonly selected: boolean;
    readonly onDidChange: FacadeEvent<void>;
}

export interface LogOptions {
    /** Max number of log entries to retrieve. If not specified, the default is 32. */
    readonly maxEntries?: number;
    readonly path?: string;
    /** A commit range, such as "0a47c67f0fb52dd11562af48658bc1dff1d75a38..0bb4bdea78e1db44d728fd6894720071e303304f" */
    readonly range?: string;
    readonly reverse?: boolean;
    readonly sortByAuthorDate?: boolean;
    readonly shortStats?: boolean;
    readonly author?: string;
    readonly grep?: string;
    readonly refNames?: string[];
    readonly maxParents?: number;
    readonly skip?: number;
}

export interface CommitOptions {
    all?: boolean | 'tracked';
    amend?: boolean;
    signoff?: boolean;
    signCommit?: boolean;
    empty?: boolean;
    noVerify?: boolean;
    requireUserConfig?: boolean;
    useEditor?: boolean;
    verbose?: boolean;
    postCommitCommand?: string | null;
}

export interface FetchOptions {
    remote?: string;
    ref?: string;
    all?: boolean;
    prune?: boolean;
    depth?: number;
}

export interface InitOptions {
    defaultBranch?: string;
}

export interface RefQuery {
    readonly contains?: string;
    readonly count?: number;
    readonly pattern?: string | string[];
    readonly sort?: 'alphabetically' | 'committerdate';
}

export interface BranchQuery extends RefQuery {
    readonly remote?: boolean;
}

export interface StashOptions {
    readonly message?: string;
    readonly includeUntracked?: boolean;
    readonly staged?: boolean;
}

export interface Repository {
    readonly rootUri: FacadeUri;
    readonly inputBox: InputBox;
    readonly state: RepositoryState;
    readonly ui: RepositoryUIState;
    readonly onDidCommit: FacadeEvent<void>;
    readonly onDidCheckout: FacadeEvent<void>;

    getConfigs(): Promise<{ key: string; value: string }[]>;
    getConfig(key: string): Promise<string>;
    setConfig(key: string, value: string): Promise<string>;
    unsetConfig(key: string): Promise<string>;
    getGlobalConfig(key: string): Promise<string>;

    getObjectDetails(treeish: string, path: string): Promise<{ mode: string; object: string; size: number }>;
    detectObjectType(object: string): Promise<{ mimetype: string; encoding?: string }>;
    buffer(ref: string, path: string): Promise<Uint8Array>;
    show(ref: string, path: string): Promise<string>;
    getCommit(ref: string): Promise<Commit>;

    add(paths: string[]): Promise<void>;
    revert(paths: string[]): Promise<void>;
    clean(paths: string[]): Promise<void>;

    apply(patch: string, reverse?: boolean): Promise<void>;
    diff(cached?: boolean): Promise<string>;
    diffWithHEAD(): Promise<Change[]>;
    diffWithHEAD(path: string): Promise<string>;
    diffWith(ref: string): Promise<Change[]>;
    diffWith(ref: string, path: string): Promise<string>;
    diffIndexWithHEAD(): Promise<Change[]>;
    diffIndexWithHEAD(path: string): Promise<string>;
    diffIndexWith(ref: string): Promise<Change[]>;
    diffIndexWith(ref: string, path: string): Promise<string>;
    diffBlobs(object1: string, object2: string): Promise<string>;
    diffBetween(ref1: string, ref2: string): Promise<Change[]>;
    diffBetween(ref1: string, ref2: string, path: string): Promise<string>;

    hashObject(data: string): Promise<string>;

    createBranch(name: string, checkout: boolean, ref?: string): Promise<void>;
    deleteBranch(name: string, force?: boolean): Promise<void>;
    getBranch(name: string): Promise<Branch>;
    getBranches(query: BranchQuery): Promise<Ref[]>;
    getBranchBase(ref: string): Promise<Branch | undefined>;
    setBranchUpstream(name: string, upstream: string): Promise<void>;

    checkIgnore(paths: string[]): Promise<Set<string>>;

    getRefs(query: RefQuery): Promise<Ref[]>;

    getMergeBase(ref1: string, ref2: string): Promise<string | undefined>;

    tag(name: string, message: string, ref?: string): Promise<void>;
    deleteTag(name: string): Promise<void>;

    status(): Promise<void>;
    checkout(treeish: string): Promise<void>;

    addRemote(name: string, url: string): Promise<void>;
    removeRemote(name: string): Promise<void>;
    renameRemote(name: string, newName: string): Promise<void>;

    fetch(options?: FetchOptions): Promise<void>;
    fetch(remote?: string, ref?: string, depth?: number): Promise<void>;
    pull(unshallow?: boolean): Promise<void>;
    push(remoteName?: string, branchName?: string, setUpstream?: boolean, force?: ForcePushMode): Promise<void>;

    blame(path: string): Promise<string>;
    log(options?: LogOptions): Promise<Commit[]>;

    commit(message: string, opts?: CommitOptions): Promise<void>;
    merge(ref: string): Promise<void>;
    mergeAbort(): Promise<void>;
    rebase(branch: string): Promise<void>;

    createStash(options?: StashOptions): Promise<void>;
    applyStash(index?: number): Promise<void>;
    popStash(index?: number): Promise<void>;
    dropStash(index?: number): Promise<void>;
}

export type APIState = 'uninitialized' | 'initialized';

export interface PublishEvent {
    readonly repository: Repository;
    readonly branch?: string;
}

export interface API {
    readonly state: APIState;
    readonly onDidChangeState: FacadeEvent<APIState>;
    readonly onDidPublish: FacadeEvent<PublishEvent>;
    readonly git: Git;
    readonly repositories: Repository[];
    readonly onDidOpenRepository: FacadeEvent<Repository>;
    readonly onDidCloseRepository: FacadeEvent<Repository>;

    toGitUri(uri: FacadeUri, ref: string): FacadeUri;
    getRepository(uri: FacadeUri): Repository | null;
    getRepositoryRoot(uri: FacadeUri): Promise<FacadeUri | null>;
    init(root: FacadeUri, options?: InitOptions): Promise<Repository | null>;
    openRepository(root: FacadeUri): Promise<Repository | null>;

    // Providers of VS Code's SCM UI (remote sources, credentials, post-commit commands, push error handlers,
    // branch protection): accepted and ignored, Forge has its own UI for these.
    registerRemoteSourcePublisher(publisher: unknown): FacadeDisposable;
    registerRemoteSourceProvider(provider: unknown): FacadeDisposable;
    registerCredentialsProvider(provider: unknown): FacadeDisposable;
    registerPostCommitCommandsProvider(provider: unknown): FacadeDisposable;
    registerPushErrorHandler(handler: unknown): FacadeDisposable;
    registerBranchProtectionProvider(root: FacadeUri, provider: unknown): FacadeDisposable;
}

/** `exports` of the `vscode.git` extension. */
export interface GitExtension {
    readonly enabled: boolean;
    readonly onDidChangeEnablement: FacadeEvent<boolean>;
    getAPI(version: 1): API;
}
