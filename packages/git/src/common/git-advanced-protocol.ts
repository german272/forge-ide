import type { GitChange, GitChangeKind, GitOperation, GitOperationResult } from './git-protocol.js';

/**
 * Stage 6 («Git: продвинутое») part of the GitServer contract: Log + graph, commit details, cherry-pick /
 * revert / reset / interactive rebase, conflicts and the three-pane merge, stash, shelve, annotate, file
 * history. GitServer (git-protocol.ts) extends GitAdvancedServer, so every method is reachable through the
 * same RPC proxy (`/services/forge-git`). Same conventions as git-protocol.ts: `repo` is an absolute
 * repository root, paths inside it are repository-relative with '/'. Everything heavy (git, parsing, graph
 * layout, diff3, blame) runs in the backend; the frontend gets small ready-made data.
 * Design: docs/stage6-design.md.
 */

// ---------------------------------------------------------------------------------------------------------
// Log and graph (owner: node/core/log, browser/log)

/** First page of the Log, and every next page (spec: «подгрузка порциями по 500 коммитов»). */
export const LOG_PAGE_SIZE = 500;

export interface GitLogFilter {
    /**
     * Start points: branch / tag names or revisions. Undefined or empty = every local and remote branch,
     * tags and HEAD (`--branches --remotes --tags HEAD`), like WebStorm's «All branches».
     */
    readonly refs?: readonly string[];
    /** Substring of the author name or e-mail (case-insensitive). */
    readonly author?: string;
    /** Epoch ms, inclusive (committer date, git's --since / --until semantics). */
    readonly since?: number;
    readonly until?: number;
    /** Repository-relative paths (files or folders): only commits touching them. */
    readonly paths?: readonly string[];
    /** Substring of the commit message (case-insensitive, fixed string). */
    readonly text?: string;
    /** Hash or hash prefix (≥ 4 hex chars): only that commit (search by hash). */
    readonly hash?: string;
}

export interface GitLogRequest {
    readonly repo: string;
    readonly filter?: GitLogFilter;
    /** Opaque cursor of the next page (GitLogPage.nextCursor); omitted = the first page. */
    readonly cursor?: string;
    /** Default LOG_PAGE_SIZE. */
    readonly limit?: number;
}

/** A ref decorating a commit in the Log. */
export interface GitLogRef {
    /** Short name: "main", "origin/main", "v1.0". */
    readonly name: string;
    readonly type: 'local' | 'remote' | 'tag';
    /** The current branch (HEAD points to it). */
    readonly head?: boolean;
}

export interface GitLogCommit {
    readonly oid: string;
    readonly shortOid: string;
    /** Parent ids (empty for a root commit, 2+ for merges). */
    readonly parents: readonly string[];
    readonly subject: string;
    readonly author: string;
    readonly authorEmail: string;
    /** Epoch ms (author date). */
    readonly date: number;
    readonly refs: readonly GitLogRef[];
    /** HEAD is detached at this commit, or this is the commit the current branch points to. */
    readonly isHead?: boolean;
}

/**
 * One line segment of the graph inside one row. Columns are 0-based lanes; a row is drawn on its own:
 *  - 'top'    : from (from, top edge of the row) to (to, middle of the row);
 *  - 'bottom' : from (from, middle of the row) to (to, bottom edge of the row).
 * A lane passing straight through a row is a 'top' and a 'bottom' segment with from = to.
 */
export interface GitGraphSegment {
    readonly from: number;
    readonly to: number;
    readonly half: 'top' | 'bottom';
    /** Index into the graph palette (theme tokens), stable per lane / branch. */
    readonly color: number;
}

export interface GitGraphRow {
    /** Lane of this row's commit node. */
    readonly column: number;
    readonly color: number;
    readonly segments: readonly GitGraphSegment[];
}

export interface GitLogPage {
    readonly commits: readonly GitLogCommit[];
    /** Same length and order as `commits`: the graph of each row (computed in the backend). */
    readonly graph: readonly GitGraphRow[];
    /** Present when there are more commits; pass it back as GitLogRequest.cursor. */
    readonly nextCursor?: string;
    /** Widest lane count so far (the graph column width). */
    readonly maxColumns: number;
}

export interface GitCommitDetails {
    readonly oid: string;
    readonly parents: readonly string[];
    readonly author: string;
    readonly authorEmail: string;
    readonly date: number;
    readonly committer: string;
    readonly committerEmail: string;
    readonly commitDate: number;
    /** Full message (subject + body). */
    readonly message: string;
    /** Changed files against the first parent (root commit: against the empty tree). */
    readonly changes: readonly GitChange[];
}

/** Branches and tags containing a commit (slower: a separate call, shown when it arrives). */
export interface GitContainingRefs {
    readonly branches: readonly string[];
    readonly tags: readonly string[];
    /** Lists were capped (100 each). */
    readonly truncated: boolean;
}

/** Authors for the Log's author filter (most active first, max 500). */
export interface GitAuthor {
    readonly name: string;
    readonly email: string;
}

// ---------------------------------------------------------------------------------------------------------
// History rewriting: cherry-pick, revert, reset, interactive rebase, continue / abort / skip
// (owner: node/core/rewrite, browser/rewrite)

export type GitResetMode = 'soft' | 'mixed' | 'hard' | 'keep';

export type GitRebaseAction = 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';

export interface GitRebaseEntry {
    readonly oid: string;
    readonly action: GitRebaseAction;
    /** New message for 'reword', and the combined message for the first 'squash' group (optional). */
    readonly message?: string;
}

/** Commits an interactive rebase from `oid` would rewrite (oid … HEAD), oldest first. */
export interface GitRebasePlan {
    readonly repo: string;
    /** Upstream passed to `git rebase -i`: the parent of the first commit, or undefined for `--root`. */
    readonly upstream?: string;
    readonly commits: readonly (GitLogCommit & { readonly message: string })[];
    /** Why the plan cannot be rebased (merge commits in range, detached HEAD, operation in progress…). */
    readonly blocked?: string;
}

export interface GitInteractiveRebaseRequest {
    readonly repo: string;
    /** GitRebasePlan.upstream (undefined = --root). */
    readonly upstream?: string;
    /** Oldest first; every commit of the plan exactly once (dropped ones with action 'drop'). */
    readonly entries: readonly GitRebaseEntry[];
}

/** Extra fields of GitOperationResult for operations that can stop half-way. */
export interface GitStoppedResult extends GitOperationResult {
    /** The operation stopped and is in progress (status.operation is set): conflicts, or 'edit'. */
    readonly stopped?: 'conflicts' | 'edit';
}

// ---------------------------------------------------------------------------------------------------------
// Conflicts and three-pane merge (owner: node/core/merge, common/merge, browser/merge)

export type GitConflictSideState = 'modified' | 'added' | 'deleted';

export interface GitConflictFile {
    readonly path: string;
    /** What «yours» (ours, HEAD) did to the file. */
    readonly ours: GitConflictSideState;
    /** What «theirs» (the merged / picked / rebased-onto commit) did. */
    readonly theirs: GitConflictSideState;
    readonly binary: boolean;
}

export interface GitConflicts {
    readonly repo: string;
    readonly operation?: GitOperation;
    /** Labels for the dialog columns: "main (yours)", "feature (theirs)", commit subject for picks. */
    readonly oursLabel: string;
    readonly theirsLabel: string;
    readonly files: readonly GitConflictFile[];
}

/** A region of the three-way merge, in line numbers of each version (1-based, end exclusive). */
export interface GitMergeChunk {
    readonly kind: 'unchanged' | 'ours' | 'theirs' | 'both-same' | 'conflict';
    readonly base: { readonly start: number; readonly end: number };
    readonly ours: { readonly start: number; readonly end: number };
    readonly theirs: { readonly start: number; readonly end: number };
}

export interface GitMergeModel {
    readonly repo: string;
    readonly path: string;
    readonly oursLabel: string;
    readonly theirsLabel: string;
    /** Stage 1/2/3 contents; undefined when that side has no file (added / deleted). */
    readonly base?: string;
    readonly ours?: string;
    readonly theirs?: string;
    readonly binary: boolean;
    /** diff3 of base / ours / theirs (computed in the backend). */
    readonly chunks: readonly GitMergeChunk[];
    readonly eol: '\n' | '\r\n';
}

// ---------------------------------------------------------------------------------------------------------
// Stash (git stash) and Shelf (our patches in ~/.forge/projects/<projectId>/shelf/)
// (owner: node/core/stash, browser/stash)

export interface GitStashEntry {
    /** "stash@{0}". */
    readonly ref: string;
    readonly index: number;
    readonly oid: string;
    readonly message: string;
    /** Branch the stash was made on. */
    readonly branch?: string;
    readonly date: number;
}

export interface GitStashRequest {
    readonly repo: string;
    readonly message?: string;
    readonly includeUntracked: boolean;
    readonly keepIndex: boolean;
    /** Only these paths (`git stash push -- paths`); omitted = everything. */
    readonly paths?: readonly string[];
}

export interface GitUnstashRequest {
    readonly repo: string;
    readonly ref: string;
    /** Pop (apply and drop) instead of apply. */
    readonly pop: boolean;
    readonly reinstateIndex: boolean;
    /** Apply onto a new branch (`git stash branch <name> <ref>`). */
    readonly branch?: string;
}

export interface GitShelf {
    readonly id: string;
    readonly projectId: string;
    readonly repo: string;
    /** Description given by the user. */
    readonly name: string;
    readonly date: number;
    readonly files: readonly { readonly path: string; readonly kind: GitChangeKind; readonly origPath?: string }[];
}

export interface GitShelveRequest {
    readonly projectId: string;
    readonly repo: string;
    readonly name: string;
    /** Repository-relative paths to shelve (changes against HEAD, untracked files included). */
    readonly paths: readonly string[];
    /** Rollback the shelved changes in the working tree afterwards (WebStorm default: true). */
    readonly rollback: boolean;
}

export interface GitUnshelveRequest {
    readonly projectId: string;
    readonly shelfId: string;
    /** Only these files; omitted = all. */
    readonly paths?: readonly string[];
    /** Remove the applied files from the shelf (WebStorm «Remove successfully applied files»). */
    readonly removeApplied: boolean;
}

/** Before / after contents of a shelved file, for the diff viewer. */
export interface GitShelvedFileContent {
    readonly before?: string;
    readonly after?: string;
    readonly binary: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Annotate (blame) and File History (owner: node/core/blame, browser/annotate)

export interface GitBlameCommit {
    readonly oid: string;
    readonly shortOid: string;
    readonly author: string;
    readonly authorEmail: string;
    /** Epoch ms (author date). */
    readonly date: number;
    readonly subject: string;
    /** Uncommitted lines ("Not Committed Yet"). */
    readonly uncommitted: boolean;
}

export interface GitBlame {
    readonly repo: string;
    readonly path: string;
    /** Distinct commits. */
    readonly commits: readonly GitBlameCommit[];
    /** Per line of the text (index 0 = line 1): index into `commits`. */
    readonly lines: readonly number[];
}

export interface GitBlameRequest {
    readonly repo: string;
    readonly path: string;
    /** Current editor text (`git blame --contents -`); omitted = the file on disk. */
    readonly text?: string;
    /** Blame at a revision instead of the working tree. */
    readonly ref?: string;
}

export interface GitFileHistoryRequest {
    readonly repo: string;
    readonly path: string;
    readonly cursor?: string;
    /** Default LOG_PAGE_SIZE. */
    readonly limit?: number;
}

export interface GitFileHistoryEntry {
    readonly commit: GitLogCommit;
    /** Path of the file in this commit (`--follow` across renames). */
    readonly path: string;
    readonly origPath?: string;
    readonly kind: GitChangeKind;
}

export interface GitFileHistoryPage {
    readonly entries: readonly GitFileHistoryEntry[];
    readonly nextCursor?: string;
}

// ---------------------------------------------------------------------------------------------------------
// RPC (implemented by GitServerImpl → GitService → the feature classes in node/core/<feature>)

export interface GitAdvancedServer {
    // Log
    getLog(request: GitLogRequest): Promise<GitLogPage>;
    getCommitDetails(repo: string, oid: string): Promise<GitCommitDetails>;
    getContainingRefs(repo: string, oid: string): Promise<GitContainingRefs>;
    getAuthors(repo: string): Promise<GitAuthor[]>;
    /** Changed files between a revision and another revision or the working tree ('working'), two-dot. */
    getChanges(repo: string, from: string, to: string): Promise<readonly GitChange[]>;
    createTag(repo: string, name: string, ref: string, message?: string): Promise<GitOperationResult>;

    // Rewrite
    cherryPick(repo: string, oids: readonly string[]): Promise<GitStoppedResult>;
    revert(repo: string, oids: readonly string[]): Promise<GitStoppedResult>;
    reset(repo: string, ref: string, mode: GitResetMode): Promise<GitOperationResult>;
    getRebasePlan(repo: string, oid: string): Promise<GitRebasePlan>;
    interactiveRebase(request: GitInteractiveRebaseRequest): Promise<GitStoppedResult>;
    /** Continue the operation in progress (merge → commit, rebase / cherry-pick / revert --continue). */
    continueOperation(repo: string): Promise<GitStoppedResult>;
    abortOperation(repo: string): Promise<GitOperationResult>;
    /** rebase / cherry-pick / revert --skip. */
    skipOperation(repo: string): Promise<GitStoppedResult>;

    // Conflicts and merge
    getConflicts(repo: string): Promise<GitConflicts>;
    getMergeModel(repo: string, path: string): Promise<GitMergeModel>;
    /** Accept Yours / Accept Theirs for whole files (deletions included), then mark them resolved. */
    acceptConflictSide(repo: string, paths: readonly string[], side: 'ours' | 'theirs'): Promise<GitOperationResult>;
    /** Writes the merged text (when given) and marks the file resolved (`git add`, or `git rm` if absent). */
    resolveConflict(repo: string, path: string, text: string | undefined): Promise<GitOperationResult>;

    // Stash
    getStashes(repo: string): Promise<GitStashEntry[]>;
    stash(request: GitStashRequest): Promise<GitOperationResult>;
    unstash(request: GitUnstashRequest): Promise<GitStoppedResult>;
    dropStash(repo: string, ref: string): Promise<GitOperationResult>;
    clearStashes(repo: string): Promise<GitOperationResult>;
    getStashChanges(repo: string, ref: string): Promise<readonly GitChange[]>;

    // Shelf
    getShelves(projectId: string): Promise<GitShelf[]>;
    shelve(request: GitShelveRequest): Promise<GitOperationResult & { readonly shelf?: GitShelf }>;
    unshelve(request: GitUnshelveRequest): Promise<GitStoppedResult>;
    deleteShelf(projectId: string, shelfId: string): Promise<void>;
    renameShelf(projectId: string, shelfId: string, name: string): Promise<void>;
    getShelvedFile(projectId: string, shelfId: string, path: string): Promise<GitShelvedFileContent>;

    // Annotate and file history
    blame(request: GitBlameRequest): Promise<GitBlame>;
    getFileHistory(request: GitFileHistoryRequest): Promise<GitFileHistoryPage>;
}
