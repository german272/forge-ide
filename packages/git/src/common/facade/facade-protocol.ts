import type { GitBranchState, GitChange, GitOperation, GitRemote, GitRepositoryKind } from '../git-protocol.js';

/**
 * Contract between our frontend (browser/facade) and the `vscode.git` facade extension
 * (packages/git/vscode-extension), which runs in the plugin host. They talk through commands only:
 *   - the extension asks the frontend for the state and sends write operations (GET_STATE, WRITE), so writes go
 *     through GitService's queue, the Git Console and the askpass dialog like any Forge git operation;
 *   - the frontend pushes changes to the extension (DID_CHANGE, registered by the extension once it is active).
 * Reads (show, log, diff, config, refs) are run by the extension itself with the system git, like VS Code does.
 */
export namespace GitFacadeCommands {
    /** Frontend → FacadeSnapshot of every repository of the project. Starts the change bridge. */
    export const GET_STATE = 'forge.gitFacade.getState';
    /** Frontend: FacadeWriteRequest → FacadeWriteResult. */
    export const WRITE = 'forge.gitFacade.write';
    /** Extension: receives a FacadeSnapshot with the repositories that changed. */
    export const DID_CHANGE = 'forge.gitFacade.extension.didChange';
    /** Extension, in the palette as «Git Facade: Show Repositories»: what the facade API serves. */
    export const SHOW_REPOSITORIES = 'forge.gitFacade.showRepositories';
}

export interface FacadeRepositoryDto {
    /** Absolute path of the working tree root. */
    readonly root: string;
    readonly kind: GitRepositoryKind;
    /** undefined until the first status arrived. */
    readonly branch: GitBranchState | undefined;
    readonly changes: readonly GitChange[];
    readonly operation?: GitOperation;
    readonly remotes: readonly GitRemote[];
    /** Increases whenever refs changed (checkout, branch ops, fetch): the extension reloads refs it serves. */
    readonly refsVersion: number;
    /** GitStatus.generation of `changes` (0 = no status yet). */
    readonly generation: number;
}

/** Arg of GitFacadeCommands.GET_STATE. */
export interface FacadeStateRequest {
    /** Only these repositories (default: all). */
    readonly roots?: readonly string[];
    /** Re-read the remotes (after the facade changed them with git directly). */
    readonly reloadRemotes?: boolean;
}

export interface FacadeSnapshot {
    /** Roots of all repositories of the project, in the order of GitRepositories (main first). */
    readonly roots: readonly string[];
    /** Full state of these repositories: all of them for GET_STATE, the changed ones for DID_CHANGE. */
    readonly repositories: readonly FacadeRepositoryDto[];
}

/** Write operations of the API that GitServer implements. Paths are repository-relative. */
export type FacadeWriteRequest =
    | { readonly op: 'commit'; readonly repo: string; readonly message: string; readonly all?: boolean | 'tracked'; readonly amend?: boolean; readonly noVerify?: boolean }
    | { readonly op: 'checkout'; readonly repo: string; readonly ref: string }
    | { readonly op: 'createBranch'; readonly repo: string; readonly name: string; readonly checkout: boolean; readonly ref?: string }
    | { readonly op: 'deleteBranch'; readonly repo: string; readonly name: string; readonly force: boolean }
    | { readonly op: 'fetch'; readonly repo: string }
    | { readonly op: 'pull'; readonly repo: string }
    | { readonly op: 'push'; readonly repo: string; readonly remote?: string; readonly branch?: string; readonly setUpstream?: boolean; readonly force?: boolean }
    | { readonly op: 'add'; readonly repo: string; readonly paths: readonly string[] }
    | { readonly op: 'clean'; readonly repo: string; readonly paths: readonly string[] }
    | { readonly op: 'merge'; readonly repo: string; readonly ref: string }
    | { readonly op: 'mergeAbort'; readonly repo: string }
    | { readonly op: 'rebase'; readonly repo: string; readonly onto: string }
    | { readonly op: 'tag'; readonly repo: string; readonly name: string; readonly ref: string; readonly message?: string }
    | { readonly op: 'stash'; readonly repo: string; readonly message?: string; readonly includeUntracked: boolean }
    | { readonly op: 'unstash'; readonly repo: string; readonly index: number; readonly pop: boolean }
    | { readonly op: 'dropStash'; readonly repo: string; readonly index: number }
    | { readonly op: 'status'; readonly repo: string };

export type FacadeWriteOp = FacadeWriteRequest['op'];

export interface FacadeWriteResult {
    readonly ok: boolean;
    readonly error?: string;
    /** The repository right after the operation (its new status already arrived in the frontend). */
    readonly state?: FacadeRepositoryDto;
}
