import type { Event } from '@theia/core/lib/common/event';
import type URI from '@theia/core/lib/common/uri';
import type {
    GitAskpassRequest, GitChange, GitConsoleEntry, GitConsoleUpdate, GitFetchInfo, GitRepository, GitServer, GitStatus
} from '../common/git-protocol.js';

/**
 * Frontend contract of packages/git (stage 5). Three frontend modules share it:
 *   - git-frontend-module (src/browser/core, src/browser/commit): GitRepositories, GitClientEvents,
 *     CommitSelection, the Commit tool window, the tree / project-tab adapters;
 *   - diff/diff-frontend-module: the diff editor and the change gutter (ForgeGitCommands.OPEN_DIFF,
 *     ROLLBACK_FILE, DIFF_NEXT/PREVIOUS_CHANGE);
 *   - branches/branches-frontend-module: branch button, branches popup, Push dialog, Pull / Update Project,
 *     Fetch, the askpass dialog and the Git tool window (bottom, Alt+9) with its Console tab.
 * The modules talk only through these symbols and the command ids in @forge/core (ForgeGitCommands).
 */

/** The git state of this frontend's project, fed by GitServer events. Bound by git-frontend-module. */
export const GitRepositories = Symbol('GitRepositories');
export interface GitRepositories {
    /** The RPC proxy, for calls not wrapped here. */
    readonly server: GitServer;
    /** Resolves when the project's repositories are known (after the first frame; never blocks startup). */
    readonly ready: Promise<void>;
    readonly repositories: readonly GitRepository[];
    readonly onDidChangeRepositories: Event<void>;
    /**
     * The repository the title bar / status bar / Push act on: the one containing the project root, else the
     * first one. undefined = the project is not under git.
     */
    readonly primary: GitRepository | undefined;
    getStatus(repo: string): GitStatus | undefined;
    readonly onDidChangeStatus: Event<GitStatus>;
    /** The deepest repository containing this file (URI or absolute path). */
    repositoryOf(file: URI | string): GitRepository | undefined;
    /** Repository-relative path of an absolute path / URI inside `repo`. */
    relativePath(repo: GitRepository | string, file: URI | string): string;
    /** Absolute path of a repository-relative path. */
    absolutePath(repo: GitRepository | string, path: string): string;
    /** The change of a file, if it has one. */
    changeOf(file: URI | string): { readonly repo: GitRepository; readonly change: GitChange } | undefined;
    /** true when any repository of the project has changes (the blue dot on the project tab). */
    readonly hasChanges: boolean;
    getFetchInfo(repo: string): GitFetchInfo | undefined;
    readonly onDidChangeFetchInfo: Event<GitFetchInfo>;
    /** Refs changed in this repository (checkout, branch ops, fetch). */
    readonly onDidChangeRefs: Event<string>;
    /** Asks the backend for an incremental status of these files now (the editor saved them). */
    refreshFiles(files: readonly (URI | string)[]): Promise<void>;
    refreshAll(): Promise<void>;
}

/** Raw GitClient events the other modules need (console, askpass). Bound by git-frontend-module. */
export const GitClientEvents = Symbol('GitClientEvents');
export interface GitClientEvents {
    readonly onConsoleEntry: Event<GitConsoleEntry>;
    readonly onConsoleUpdate: Event<GitConsoleUpdate>;
    /** Exactly one listener answers (the askpass dialog in branches-frontend-module); unanswered = cancelled after 5 min. */
    readonly onAskpass: Event<GitAskpassRequest>;
}

/**
 * What goes into the next commit: per file included / excluded, and per hunk for partial commits.
 * Owned by the Commit tool window (git-frontend-module); the diff editor shows a checkbox per hunk and
 * toggles them here. Keys are absolute file paths.
 */
export const CommitSelection = Symbol('CommitSelection');
export interface CommitSelection {
    /** The file is (at least partly) included in the next commit. */
    isIncluded(file: string): boolean;
    /** 'all' | 'none' | 'partial' (some hunks excluded). */
    inclusion(file: string): 'all' | 'none' | 'partial';
    setIncluded(file: string, included: boolean): void;
    isHunkIncluded(file: string, hunkId: string): boolean;
    /** Including a hunk of an excluded file includes the file with only that hunk. */
    setHunkIncluded(file: string, hunkId: string, included: boolean): void;
    readonly onDidChange: Event<{ readonly file?: string }>;
}

/** Arg of ForgeGitCommands.OPEN_DIFF. */
export interface GitOpenDiffArgs {
    /** Repository root (absolute). */
    readonly repo: string;
    /** Repository-relative path (new path of a rename). */
    readonly path: string;
    /** Old path for renames (left side). */
    readonly origPath?: string;
    /** Left revision: 'HEAD' (default), ':' (index) or a commit id / ref. */
    readonly left?: string;
    /** Right side: 'working' (default, editable working copy) or a revision. */
    readonly right?: 'working' | string;
    /** Show per-hunk commit checkboxes (default: true when right is 'working' and left is 'HEAD'). */
    readonly selectHunks?: boolean;
    /** Reveal this 1-based line of the right side. */
    readonly line?: number;
    /** Keep focus where it is (preview from the Commit window). */
    readonly preserveFocus?: boolean;
}

/** Optional arg of ForgeGitCommands.PUSH. */
export interface GitPushDialogArgs {
    readonly repo?: string;
    readonly branch?: string;
}

/** URI scheme of read-only file revisions shown in diffs: `forge-git:/abs/path/file.ts?{"repo":…,"ref":"HEAD"}`. */
export const GIT_REVISION_SCHEME = 'forge-git';

export interface GitRevisionQuery {
    readonly repo: string;
    /** Repository-relative path. */
    readonly path: string;
    readonly ref: string;
}

// ---------------------------------------------------------------------------------------------------------
// Stage 6: command args shared between the Log, rewrite, merge, stash, annotate modules

/** Arg of ForgeGitCommands.SHOW_LOG: reveal and select a commit (Annotate click, File History). */
export interface GitShowInLogArgs {
    readonly repo: string;
    readonly oid: string;
}

/**
 * Arg of the commit actions (CHECKOUT_REVISION, NEW_BRANCH_FROM_COMMIT, NEW_TAG, CHERRY_PICK, REVERT_COMMIT,
 * RESET_TO_COMMIT, INTERACTIVE_REBASE, COMPARE_WITH_LOCAL, COPY_REVISION). Without it the command uses the
 * commits selected in the Log (GitLogSelection).
 */
export interface GitCommitActionArgs {
    readonly repo: string;
    /** Newest first as selected in the Log; actions on one commit use the first. */
    readonly oids: readonly string[];
}

/** Arg of ForgeGitCommands.OPEN_MERGE. */
export interface GitMergeArgs {
    readonly repo: string;
    /** Repository-relative path of the conflicted file. */
    readonly path: string;
}

/**
 * The commits selected in the Log tab (bound by the log module; empty until the Log was opened). The commit
 * commands of the rewrite module fall back to it when they are run from the palette (F1) without args.
 */
export const GitLogSelection = Symbol('GitLogSelection');
export interface GitLogSelection {
    readonly selection: GitCommitActionArgs | undefined;
    readonly onDidChange: Event<GitCommitActionArgs | undefined>;
    /** Set by the Log view. */
    set(selection: GitCommitActionArgs | undefined): void;
}

/** Tab ids of the Git tool window (GitToolWindowTab.id, ordered by GitToolWindowTab.order). */
export namespace GitToolWindowTabs {
    export const LOG = 'log';            // order 10
    export const STASH = 'stash';        // order 30
    export const SHELF = 'shelf';        // order 40
    export const FILE_HISTORY = 'history'; // order 50 («History: <file>»)
    export const CONSOLE = 'console';    // order 100 (stage 5)
}

/** What the operation banner over the Commit tool window shows («Rebasing main (2/5) — Continue · Skip · Abort»). */
export interface GitOperationBannerState {
    readonly repo: string;
    readonly text: string;
    readonly canSkip: boolean;
}

/**
 * The merge / rebase / cherry-pick / revert in progress, for the banner at the top of the Commit tool window.
 * Bound by the rewrite module (optional for the Commit window); its buttons run ForgeGitCommands
 * CONTINUE_OPERATION / SKIP_OPERATION / ABORT_OPERATION with the repository root.
 */
export const GitOperationBanner = Symbol('GitOperationBanner');
export interface GitOperationBanner {
    readonly state: GitOperationBannerState | undefined;
    readonly onDidChange: Event<void>;
}
