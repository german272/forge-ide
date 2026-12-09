import type { RpcServer } from '@theia/core/lib/common/messaging/proxy-factory';
import type { GitAdvancedServer } from './git-advanced-protocol.js';

/**
 * Stage 5 contract between the GitService backend (src/node) and the frontends (one per project view).
 * Paths: `repo` and `projectRoot` are absolute file system paths (no trailing slash); file paths inside a
 * repository are repository-relative with '/' separators. Everything heavy (git, parsing, diffs) runs in
 * the backend; the frontend gets small, ready-made data.
 */
export const FORGE_GIT_PATH = '/services/forge-git';

// ---------------------------------------------------------------------------------------------------------
// Repositories and status

export type GitRepositoryKind = 'main' | 'nested' | 'submodule';

export interface GitRepository {
    /** Absolute path of the working tree root. */
    readonly root: string;
    /** Absolute path of the git dir (`.git` folder, or the folder a `.git` file points to). */
    readonly gitDir: string;
    readonly kind: GitRepositoryKind;
    /** Display name: the folder name, relative path for nested ones ("packages/lib"). */
    readonly name: string;
}

/** Kind of a change, WebStorm-style (file colour in the tree and the Commit window). */
export type GitChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflict';

export interface GitChange {
    /** Repository-relative path (the new path for renames). */
    readonly path: string;
    /** Old path of a rename / copy. */
    readonly origPath?: string;
    readonly kind: GitChangeKind;
    /** Porcelain v2 XY letters ('.' = unchanged), e.g. 'M.', '.M', 'MM', 'A.', '??'. */
    readonly xy: string;
    /** Has staged changes (X != '.'). Informational: commits use their own index, see GitCommitRequest. */
    readonly staged: boolean;
    /** Has unstaged changes in the working tree (Y != '.'). */
    readonly unstaged: boolean;
    /** Submodule entry (porcelain v2 `S...` field). */
    readonly submodule?: boolean;
}

export interface GitBranchState {
    /** Current branch name; undefined when HEAD is detached or the repo has no commits yet and no branch. */
    readonly head: string | undefined;
    /** Commit id of HEAD; undefined in an empty repository. */
    readonly oid: string | undefined;
    readonly detached: boolean;
    /** Upstream like "origin/main". */
    readonly upstream?: string;
    /** Commits ahead / behind the upstream (0 without upstream). */
    readonly ahead: number;
    readonly behind: number;
}

/** In-progress operation detected from the git dir (MERGE_HEAD, rebase-merge/, …). */
export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface GitStatus {
    readonly repo: string;
    readonly branch: GitBranchState;
    /** Changes, sorted by path. Ignored files are not here (see `ignored`). */
    readonly changes: readonly GitChange[];
    /**
     * Ignored paths for the tree's grey colour (`--ignored=matching`): folders end with '/' and cover
     * everything inside. Capped like `changes`.
     */
    readonly ignored: readonly string[];
    /** true when the change list was capped at MAX_STATUS_ENTRIES (huge untracked folders). */
    readonly truncated: boolean;
    readonly operation?: GitOperation;
    /** Increases with every status the backend publishes for this repo. */
    readonly generation: number;
    /** Epoch ms when git finished computing it. */
    readonly computedAt: number;
}

export const MAX_STATUS_ENTRIES = 20_000;

// ---------------------------------------------------------------------------------------------------------
// Diffs and hunks

/**
 * A hunk of `git diff -U0` between a base (HEAD, or the index) and the working tree file.
 * Line numbers are 1-based; for a pure insertion `oldLines` is 0 and `oldStart` is the line after
 * which the lines are inserted (git's convention); for a pure deletion `newLines` is 0 likewise.
 */
export interface GitHunk {
    /**
     * Stable id within one file diff: `${oldStart},${oldLines},${newStart},${newLines}:${hash of the text}`.
     * Partial commits send ids; the backend recomputes the diff and refuses ids that no longer match.
     */
    readonly id: string;
    readonly oldStart: number;
    readonly oldLines: number;
    readonly newStart: number;
    readonly newLines: number;
    /** Removed lines (without '-' and without line terminators). */
    readonly oldText: readonly string[];
    /** Added lines (without '+'). */
    readonly newText: readonly string[];
}

export interface GitFileDiff {
    readonly repo: string;
    readonly path: string;
    /** Binary files have no hunks. */
    readonly binary: boolean;
    readonly hunks: readonly GitHunk[];
}

/** Change gutter: a line range of the current text compared with HEAD. */
export type GitLineChangeKind = 'added' | 'modified' | 'deleted';

export interface GitLineChange {
    readonly kind: GitLineChangeKind;
    /** 1-based first line in the current text; for 'deleted' the line after which lines were removed (0 = top). */
    readonly startLine: number;
    /** Lines in the current text (0 for 'deleted'). */
    readonly lineCount: number;
    /** The base (HEAD) lines this range replaces: Rollback puts them back. Empty for 'added'. */
    readonly baseText: readonly string[];
    /** 1-based first line of `baseText` in the base file. */
    readonly baseStart: number;
}

export interface GitLineChangesRequest {
    readonly repo: string;
    readonly path: string;
    /** Current editor text; omitted = the file on disk. */
    readonly text?: string;
    /** Base revision, default 'HEAD'. */
    readonly ref?: string;
}

export interface GitLineChangesResult {
    /** false when the file is not tracked at the base (new file: everything is 'added', gutter shows one bar). */
    readonly tracked: boolean;
    readonly changes: readonly GitLineChange[];
}

/** Diff of a file larger than this is computed in a worker thread (spec: «больше 5 МБ … в worker»). */
export const LARGE_DIFF_BYTES = 5 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------
// Commit

/** A file to commit; `hunks` given = partial commit of only these hunks of `git diff -U0 HEAD -- path`. */
export interface GitCommitFile {
    readonly path: string;
    /** For renames: the old path, committed together (its deletion). */
    readonly origPath?: string;
    /** Hunk ids (GitHunk.id) to include; omitted = the whole file. Not allowed for binary/untracked files. */
    readonly hunks?: readonly string[];
}

export interface GitCommitRequest {
    readonly repo: string;
    readonly message: string;
    readonly files: readonly GitCommitFile[];
    readonly amend: boolean;
    /** false → `--no-verify` (the «Run Git hooks» option). */
    readonly runHooks: boolean;
}

export interface GitCommitResult {
    readonly ok: boolean;
    /** New HEAD commit id. */
    readonly oid?: string;
    /** Failure: git's stderr/stdout (a failing hook's output is shown to the user as is). */
    readonly error?: string;
    readonly hookFailed?: boolean;
    /** Partial commit refused because the file changed after the hunks were picked. */
    readonly staleHunks?: readonly string[];
    /** Stopped by cancelCommit: nothing was committed. */
    readonly cancelled?: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Branches, remotes, push, pull

export interface GitRef {
    /** Short name: "main", "origin/main". */
    readonly name: string;
    /** Full ref: "refs/heads/main". */
    readonly fullName: string;
    readonly type: 'local' | 'remote' | 'tag';
    readonly oid: string;
    /** Local branches: upstream short name and ahead/behind against it. */
    readonly upstream?: string;
    readonly ahead?: number;
    readonly behind?: number;
    /** Upstream configured but the remote branch is gone. */
    readonly upstreamGone?: boolean;
    readonly current?: boolean;
    /** Epoch ms of the tip commit (committer date). */
    readonly committedAt?: number;
}

export interface GitBranches {
    readonly repo: string;
    readonly current: string | undefined;
    /** Recently checked out local branches (HEAD reflog), most recent first, without the current one. */
    readonly recent: readonly string[];
    readonly local: readonly GitRef[];
    readonly remote: readonly GitRef[];
}

export interface GitRemote {
    readonly name: string;
    readonly fetchUrl: string;
    readonly pushUrl: string;
}

export interface GitCommitSummary {
    readonly oid: string;
    readonly shortOid: string;
    readonly subject: string;
    readonly author: string;
    /** Epoch ms (author date). */
    readonly date: number;
}

export interface GitOutgoingRequest {
    readonly repo: string;
    /** Local branch name. */
    readonly branch: string;
    readonly remote: string;
    /** Target branch on the remote (default: the upstream's branch, else the same name). */
    readonly remoteBranch: string;
}

export interface GitOutgoing {
    /** Commits that `branch` has and `remote/remoteBranch` does not, newest first (max 500). */
    readonly commits: readonly GitCommitSummary[];
    /** The remote branch does not exist yet (push creates it). */
    readonly newBranch: boolean;
}

export type GitPushForce = 'none' | 'with-lease';

export interface GitPushRequest {
    readonly repo: string;
    readonly branch: string;
    readonly remote: string;
    readonly remoteBranch: string;
    readonly force: GitPushForce;
    /** `--set-upstream` (default when the branch has no upstream). */
    readonly setUpstream: boolean;
    readonly tags?: boolean;
}

export type GitPullMode = 'merge' | 'rebase';

export interface GitPullRequest {
    readonly repo: string;
    readonly mode: GitPullMode;
    /** Default: the upstream of the current branch. */
    readonly remote?: string;
    readonly remoteBranch?: string;
}

/** Result of a write operation (checkout, merge, pull, push, branch ops, rollback, fetch). */
export interface GitOperationResult {
    readonly ok: boolean;
    /** git's combined output, for notifications. */
    readonly output: string;
    readonly error?: string;
    /** Merge/rebase/pull stopped with conflicts (stage 6: the conflicts dialog opens). */
    readonly conflicts?: readonly string[];
    /** The user cancelled the credentials prompt. */
    readonly cancelled?: boolean;
}

export interface GitCheckoutRequest {
    readonly repo: string;
    /** Branch, remote branch (creates a tracking local branch), tag or revision. */
    readonly ref: string;
    /** Create a new branch with this name starting at `ref` (New Branch / New branch from). */
    readonly newBranch?: string;
}

export interface GitFetchInfo {
    readonly repo: string;
    /** Epoch ms of the last successful fetch (ours or FETCH_HEAD mtime), undefined if never. */
    readonly lastFetchAt?: number;
    readonly running: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Console (Git tool window) and askpass

export type GitConsoleStream = 'command' | 'stdout' | 'stderr' | 'info';

/** One command in the Console: its line, then its output as it arrives, then the exit code. */
export interface GitConsoleEntry {
    /** Unique per backend. */
    readonly id: number;
    readonly repo: string;
    /** "git push origin main" (credentials in URLs masked). */
    readonly commandLine: string;
    readonly startedAt: number;
    /** Background commands (status, auto fetch) are shown dimmed and without output. */
    readonly background: boolean;
}

export interface GitConsoleUpdate {
    readonly entryId: number;
    /** New output text (already truncated to the per-command cap of 64 KB). */
    readonly append?: { readonly stream: 'stdout' | 'stderr'; readonly text: string };
    /** Set once when the command finished. */
    readonly exitCode?: number;
    readonly durationMs?: number;
}

export interface GitConsoleSnapshotItem {
    readonly entry: GitConsoleEntry;
    readonly output: string;
    readonly exitCode?: number;
    readonly durationMs?: number;
}

export interface GitAskpassRequest {
    readonly id: string;
    readonly repo: string;
    /** The prompt git/ssh printed: "Username for 'https://host': ", "Password for 'https://u@host': ", "Enter passphrase for key…". */
    readonly prompt: string;
    /** Hide the input (password, passphrase). */
    readonly secret: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Changelists (stored in ~/.forge/projects/<projectId>/changelists.json, FORGE_HOME overrides ~/.forge)

export interface GitChangelist {
    readonly id: string;
    readonly name: string;
    readonly comment?: string;
    /** Absolute paths of the files assigned to this list. Changes nobody assigned go to the active list. */
    readonly files: readonly string[];
}

export interface GitChangelistsData {
    readonly version: 1;
    readonly lists: readonly GitChangelist[];
    readonly activeId: string;
    /** Last commit messages, most recent first (Ctrl+M), max 20. */
    readonly messageHistory: readonly string[];
}

export const DEFAULT_CHANGELIST_ID = 'default';
export const DEFAULT_CHANGELIST_NAME = 'Changes';

// ---------------------------------------------------------------------------------------------------------
// Settings pushed by the frontend (preferences live in the frontend)

export interface GitSettings {
    /** Background `git fetch` interval; 0 disables it. Default 10. */
    readonly autoFetchMinutes: number;
}

// ---------------------------------------------------------------------------------------------------------
// RPC

/** Events pushed to a frontend; only for repositories of the project this frontend opened. */
export interface GitClient {
    onDidChangeRepositories(projectRoot: string, repositories: readonly GitRepository[]): void;
    onDidChangeStatus(status: GitStatus): void;
    /** Fetch started / finished (status bar indicator, «Fetch 2 min ago» in the branches popup). */
    onDidChangeFetchInfo(info: GitFetchInfo): void;
    /** Branches / refs changed (checkout, branch create/delete, fetch): the popup reloads them lazily. */
    onDidChangeRefs(repo: string): void;
    onConsoleEntry(entry: GitConsoleEntry): void;
    onConsoleUpdate(update: GitConsoleUpdate): void;
    /**
     * git needs credentials for an operation this frontend started. The frontend shows the askpass dialog
     * and calls GitServer.answerAskpass. Background operations never prompt (they fail instead).
     */
    onAskpass(request: GitAskpassRequest): void;
}

export const GitServer = Symbol('GitServer');
/** Stage 6 methods (Log, rewrite, conflicts, stash, shelf, blame, file history) are in GitAdvancedServer. */
export interface GitServer extends RpcServer<GitClient>, GitAdvancedServer {
    /**
     * Start tracking a project: detect repositories (the root's repo — also when the project is a sub-folder
     * of a repo —, nested repos and submodules), watch them, compute status, schedule fetch. Returns the
     * repositories; status follows through onDidChangeStatus. Ref-counted across frontends.
     */
    openProject(projectRoot: string): Promise<GitRepository[]>;
    closeProject(projectRoot: string): Promise<void>;
    updateSettings(settings: GitSettings): Promise<void>;

    getStatus(repo: string): Promise<GitStatus | undefined>;
    /**
     * Recompute now. `paths` (repository-relative) = incremental status of only those paths (a save),
     * merged into the last full status. Resolves after the new status was pushed via onDidChangeStatus.
     */
    refresh(repo: string, paths?: readonly string[]): Promise<void>;

    /** File content at a revision: 'HEAD', ':' for the index, a commit id. undefined = not in that revision. */
    showFile(repo: string, path: string, ref: string): Promise<string | undefined>;
    /** `git diff -U0 <base> -- path` against the working tree file; base default 'HEAD'. */
    getFileDiff(repo: string, path: string, base?: string): Promise<GitFileDiff>;
    /** Change gutter of a file (current editor text vs HEAD). */
    getLineChanges(request: GitLineChangesRequest): Promise<GitLineChangesResult>;
    /** Lines added by the given files' changes containing TODO / FIXME (the «Check TODO» commit option). */
    findTodos(repo: string, files: readonly GitCommitFile[]): Promise<readonly { readonly path: string; readonly line: number; readonly text: string }[]>;

    commit(request: GitCommitRequest): Promise<GitCommitResult>;
    /** Stops the commit running in the repository (git and its hooks); its result comes back with `cancelled`. */
    cancelCommit(repo: string): Promise<void>;
    /** Message of HEAD (Amend fills the empty message with it). */
    getHeadMessage(repo: string): Promise<string | undefined>;
    /**
     * Rollback files to HEAD: tracked files restored (index and working tree), added files unstaged and,
     * with `deleteAdded`, deleted; untracked files are deleted only with `deleteAdded`.
     */
    rollback(repo: string, paths: readonly string[], options?: { readonly deleteAdded?: boolean }): Promise<GitOperationResult>;
    /** `git add` for unversioned files (Add to VCS). */
    add(repo: string, paths: readonly string[]): Promise<GitOperationResult>;

    getBranches(repo: string): Promise<GitBranches>;
    getRemotes(repo: string): Promise<GitRemote[]>;
    checkout(request: GitCheckoutRequest): Promise<GitOperationResult>;
    createBranch(repo: string, name: string, startPoint: string, checkout: boolean): Promise<GitOperationResult>;
    renameBranch(repo: string, oldName: string, newName: string): Promise<GitOperationResult>;
    /** `git branch -d` (or -D with force); remote branches: `git push <remote> --delete <branch>`. */
    deleteBranch(repo: string, name: string, options: { readonly force: boolean; readonly remote?: boolean }): Promise<GitOperationResult>;
    merge(repo: string, ref: string): Promise<GitOperationResult>;
    rebase(repo: string, onto: string): Promise<GitOperationResult>;
    /** Changed files between two refs (Compare with current), `git diff --name-status a...b`. */
    diffRefs(repo: string, from: string, to: string): Promise<readonly GitChange[]>;

    getOutgoing(request: GitOutgoingRequest): Promise<GitOutgoing>;
    push(request: GitPushRequest): Promise<GitOperationResult>;
    pull(request: GitPullRequest): Promise<GitOperationResult>;
    /** `git fetch --all --prune` in one repository (the user action; the auto fetch runs in the backend). */
    fetch(repo: string): Promise<GitOperationResult>;
    getFetchInfo(repo: string): Promise<GitFetchInfo>;

    answerAskpass(id: string, value: string | undefined): Promise<void>;
    /** Console history of the project's repositories (oldest first, at most the last 1000 entries). */
    getConsole(projectRoot: string): Promise<GitConsoleSnapshotItem[]>;

    getChangelists(projectId: string): Promise<GitChangelistsData | undefined>;
    saveChangelists(projectId: string, data: GitChangelistsData): Promise<void>;
}
