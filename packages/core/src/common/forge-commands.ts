/**
 * Command and tool-window ids shared between Forge packages.
 * `layout` implements the commands, `keymap` binds keys to them, so neither imports the other.
 */
export namespace ForgeCommands {
    /** Toggle a tool window: shows it (and focuses it) or hides it and returns focus to the editor. Arg: ToolWindowId. */
    export const TOGGLE_TOOL_WINDOW = 'forge.toolWindow.toggle';
    /** Hide every tool window (WebStorm Ctrl+Shift+F12). */
    export const HIDE_ALL_TOOL_WINDOWS = 'forge.toolWindow.hideAll';
    /** Move focus back to the active editor (WebStorm Esc from a tool window). */
    export const FOCUS_EDITOR = 'forge.focusEditor';
    /** Search Everywhere popup (Shift Shift). Until stage 2 it may delegate to Theia quick open. */
    export const SEARCH_EVERYWHERE = 'forge.searchEverywhere';
    /** Switch between Forge Dark and Forge Light. */
    export const TOGGLE_THEME = 'forge.theme.toggle';
}

/** Tool windows known in stage 1; later stages add their own (git log, find, run). */
export namespace ToolWindowId {
    export const PROJECT = 'project';
    export const COMMIT = 'commit';
    export const STRUCTURE = 'structure';
    export const TERMINAL = 'terminal';
    export const PROBLEMS = 'problems';
    export const GIT_LOG = 'git-log';
    export const RUN = 'run';
}
export type ToolWindowId = string;

/**
 * Terminal commands (stage 3). `terminal` implements them, `keymap` binds keys to them.
 * Showing / hiding the panel stays ForgeCommands.TOGGLE_TOOL_WINDOW with ToolWindowId.TERMINAL.
 */
export namespace ForgeTerminalCommands {
    /** New terminal in the project root (or `cwd` arg: string path or URI string), shown and focused. */
    export const NEW = 'forge.terminal.new';
    /** Next / previous terminal tab of the strip, shown and focused (Alt+→ / Alt+←). */
    export const NEXT = 'forge.terminal.next';
    export const PREVIOUS = 'forge.terminal.previous';
    /** Close the active terminal tab (arg: tab id). */
    export const CLOSE = 'forge.terminal.close';
    export const CLOSE_OTHERS = 'forge.terminal.closeOthers';
    /** Rename (pins the name). Arg: tab id; without a name asks in an input box. */
    export const RENAME = 'forge.terminal.rename';
    /** Restart the shell / script of a tab (arg: tab id). */
    export const RESTART = 'forge.terminal.restart';
    /** Restart every stopped (grey) restored terminal. */
    export const RESTART_ALL = 'forge.terminal.restartAll';
    /** Run a project script by id (arg: script id; second arg `{ restart: true }` for Shift+click). */
    export const RUN_SCRIPT = 'forge.terminal.runScript';
    /** Install the project's dependencies (`npm` / `yarn` / `pnpm` / `bun install`) in the `install` terminal. */
    export const INSTALL_DEPENDENCIES = 'forge.terminal.installDependencies';
    /** Open a terminal in a folder (arg: URI or path). Replaces Theia's `terminal:context` in the tree. */
    export const OPEN_IN_FOLDER = 'forge.terminal.openInFolder';
    /** Split the focused terminal right / down (Ctrl+Shift+D = right). */
    export const SPLIT_RIGHT = 'forge.terminal.splitRight';
    export const SPLIT_DOWN = 'forge.terminal.splitDown';
    /** Maximize the panel to the whole window and back (also double click on the header). */
    export const TOGGLE_MAXIMIZED = 'forge.terminal.toggleMaximized';
    /** Move the active terminal into an editor tab / back to the panel. */
    export const OPEN_IN_EDITOR = 'forge.terminal.openInEditor';
    /** Esc in the terminal: focus the editor, keep the panel (when: forgeTerminalFocus && !forgeTerminalAltScreen). */
    export const ESCAPE_TO_EDITOR = 'forge.terminal.escapeToEditor';
    /** Second Esc right after ESCAPE_TO_EDITOR: hide the panel (when: forgeTerminalEscArmed). */
    export const HIDE_PANEL = 'forge.terminal.hidePanel';
    /** Shell integration: jump to the previous / next command, copy the last command's output. */
    export const PREVIOUS_COMMAND = 'forge.terminal.previousCommand';
    export const NEXT_COMMAND = 'forge.terminal.nextCommand';
    export const COPY_LAST_OUTPUT = 'forge.terminal.copyLastOutput';
    /** Find in the terminal output (Ctrl+F when the terminal has focus). */
    export const FIND = 'forge.terminal.find';
}

/** Context keys set by `terminal`, used in keymap `when` clauses. */
export namespace ForgeTerminalContextKeys {
    /** Focus is inside a Forge terminal (panel or editor tab). */
    export const FOCUS = 'forgeTerminalFocus';
    /** The focused terminal shows a full-screen app (alternate screen: vim, less, htop): Esc goes to the app. */
    export const ALT_SCREEN = 'forgeTerminalAltScreen';
    /** Esc just moved focus from the terminal to the editor and the panel is still open. */
    export const ESC_ARMED = 'forgeTerminalEscArmed';
}

/**
 * Run configurations in the title bar (WebStorm: [config ▾] ▶ 🐞 ■). `layout` renders them and
 * registers these commands; the configurations come from a RunConfigurationProvider (stage 3:
 * project scripts from `terminal`).
 */
export namespace ForgeRunCommands {
    /** Run the selected configuration (Shift+F10 / ⌃R). Arg `{ restart: true }` restarts it. */
    export const RUN = 'forge.run.run';
    /** Stop the selected configuration (Ctrl+F2 / ⌘F2). */
    export const STOP = 'forge.run.stop';
    /** Pick the configuration in a quick pick. */
    export const SELECT_CONFIGURATION = 'forge.run.selectConfiguration';
}

/**
 * Multi-project (stage 4, packages/projects). Keys are bound by @forge/keymap
 * (Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+Alt+1…9; macOS ⌥⌘1…9).
 */
export namespace ForgeProjectCommands {
    /** Next project in recent order (Ctrl+Tab); repeated presses within 1 s walk further. */
    export const NEXT = 'forge.projects.next';
    /** Previous project in recent order (Ctrl+Shift+Tab). */
    export const PREVIOUS = 'forge.projects.previous';
    /** Arg: 1-based tab number. */
    export const SWITCH_TO = 'forge.projects.switchTo';
    /** The Recent Projects popup behind [+]. */
    export const OPEN_RECENT = 'forge.projects.openRecent';
    /** Folder dialog → the folder opens as a project tab. */
    export const OPEN_FOLDER = 'forge.projects.openFolder';
    /** URL + destination → `git clone` in the backend → new tab. */
    export const CLONE = 'forge.projects.clone';
    /** Close a project tab. Arg: project id (default: the active one). */
    export const CLOSE = 'forge.projects.close';
    /** Test/debug: put a project to sleep now. Arg: project id. */
    export const HIBERNATE = 'forge.projects.hibernate';
}

/**
 * Git (stage 5, packages/git). Keys are bound by @forge/keymap (its KeymapFutureCommands use the
 * same strings): Ctrl+K, Ctrl+Alt+K, Ctrl+Shift+K, Ctrl+T, Ctrl+Shift+`, Ctrl+Alt+Z, F7 / Shift+F7.
 */
export namespace ForgeGitCommands {
    /** Ctrl+K: show the Commit tool window and focus the message (Ctrl+Enter in the message commits). */
    export const COMMIT = 'forge.git.commit';
    /** Ctrl+Alt+K: commit the included changes, then open the Push dialog. */
    export const COMMIT_AND_PUSH = 'forge.git.commitAndPush';
    /** Ctrl+Shift+K: the Push dialog. Optional arg: GitPushDialogArgs (packages/git). */
    export const PUSH = 'forge.git.push';
    /** Ctrl+T: Update Project (pull with the preferred mode: merge or rebase). */
    export const UPDATE_PROJECT = 'forge.git.updateProject';
    /** Ctrl+Shift+`: the branches popup (also the title bar branch button and the status bar item). */
    export const BRANCHES = 'forge.git.branches';
    /** Ctrl+Alt+Z: rollback the current file (editor) or the selected files (Commit tool window), with confirmation. */
    export const ROLLBACK_FILE = 'forge.git.rollbackFile';
    /** git fetch --all --prune for the project's repositories. */
    export const FETCH = 'forge.git.fetch';
    /** Open a diff editor. Arg: GitOpenDiffArgs (packages/git). */
    export const OPEN_DIFF = 'forge.git.openDiff';
    /** Diff viewer: next / previous change (F7 / Shift+F7, when forgeDiffFocus). */
    export const DIFF_NEXT_CHANGE = 'forge.diff.nextChange';
    export const DIFF_PREVIOUS_CHANGE = 'forge.diff.previousChange';
    /** Show the Git tool window (bottom, Alt+9) on its Console tab. */
    export const SHOW_CONSOLE = 'forge.git.showConsole';

    // Stage 6 («Git: продвинутое»). Args are the interfaces in packages/git/src/browser/git-frontend-api.ts.
    /** Show the Git tool window on its Log tab. Optional arg: GitShowInLogArgs (select / reveal a commit). */
    export const SHOW_LOG = 'forge.git.showLog';
    /** Log actions on a commit. Arg: GitCommitActionArgs; without it they act on the commit selected in the Log. */
    export const CHECKOUT_REVISION = 'forge.git.log.checkout';
    export const NEW_BRANCH_FROM_COMMIT = 'forge.git.log.newBranch';
    export const NEW_TAG = 'forge.git.log.newTag';
    export const CHERRY_PICK = 'forge.git.cherryPick';
    export const REVERT_COMMIT = 'forge.git.revertCommit';
    /** Reset the current branch to a commit: soft / mixed / hard / keep, hard asks for confirmation. */
    export const RESET_TO_COMMIT = 'forge.git.resetToCommit';
    /** The interactive rebase dialog from a commit (inclusive) to HEAD. */
    export const INTERACTIVE_REBASE = 'forge.git.interactiveRebase';
    export const COMPARE_WITH_LOCAL = 'forge.git.log.compareWithLocal';
    export const COPY_REVISION = 'forge.git.log.copyRevision';
    /** Continue / abort / skip the merge, rebase, cherry-pick or revert in progress. Optional arg: repo root. */
    export const CONTINUE_OPERATION = 'forge.git.continueOperation';
    export const ABORT_OPERATION = 'forge.git.abortOperation';
    export const SKIP_OPERATION = 'forge.git.skipOperation';
    /** The conflicts dialog (Accept Yours / Accept Theirs / Merge…). Optional arg: repo root. */
    export const SHOW_CONFLICTS = 'forge.git.showConflicts';
    /** The three-pane merge of one conflicted file. Arg: GitMergeArgs. */
    export const OPEN_MERGE = 'forge.git.openMerge';
    /** Stash / Unstash, Shelve, and the Stash / Shelf tabs of the Git tool window. */
    export const STASH = 'forge.git.stash';
    export const UNSTASH = 'forge.git.unstash';
    export const SHOW_STASHES = 'forge.git.showStashes';
    export const SHELVE = 'forge.git.shelve';
    export const SHOW_SHELF = 'forge.git.showShelf';
    /** Toggle Annotate (git blame) in the gutter of the current editor. */
    export const TOGGLE_ANNOTATE = 'forge.git.toggleAnnotate';
    /** File History (`git log --follow`) of a file. Optional arg: URI string; default the current editor. */
    export const SHOW_FILE_HISTORY = 'forge.git.showFileHistory';
}

/** Context keys set by `git`, used in keymap `when` clauses. */
export namespace ForgeGitContextKeys {
    /** A Forge diff editor has focus. */
    export const DIFF_FOCUS = 'forgeDiffFocus';
    /** The commit message field has focus (Ctrl+Enter commits). */
    export const COMMIT_MESSAGE_FOCUS = 'forgeCommitMessageFocus';
}

/**
 * Local History (stage 6, packages/local-history): file snapshots on every save and before Git operations,
 * independent of Git; kept 7 days, capped at 500 MB.
 */
export namespace ForgeLocalHistoryCommands {
    /** Local History of a file or folder. Optional arg: URI string; default the current editor. */
    export const SHOW_HISTORY = 'forge.localHistory.show';
    /** Put a named label (a snapshot of the project's changed files). */
    export const PUT_LABEL = 'forge.localHistory.putLabel';
}

/**
 * Backend hook between packages/git and packages/local-history (stage 6) without a package dependency:
 * local-history binds this symbol in its backend module; git's backend injects it optionally and calls it
 * before every operation that rewrites the working tree (checkout, merge, rebase, pull, reset, stash,
 * shelve, rollback, cherry-pick, revert). Must be fast and must never throw.
 */
export const ForgeLocalHistorySnapshotter = Symbol.for('forge.localHistory.snapshotter');
export interface ForgeLocalHistorySnapshotter {
    /** Snapshot these files (absolute paths; missing ones are skipped) under `label` ("Before Checkout"). */
    snapshot(files: readonly string[], label: string): Promise<void>;
}

/**
 * Plugins (stage 7, packages/plugins): the Plugins window (Marketplace / Installed), per-project enablement
 * and the Plugin Profiler. Plugin ids are unversioned VS Code ids (`publisher.name`).
 */
export namespace ForgePluginCommands {
    /** The Plugins window. Optional arg: `{ tab?: 'marketplace' | 'installed', query?: string }`. */
    export const OPEN = 'forge.plugins.open';
    /** Install a `.vsix`. Optional arg: absolute file path; default a file dialog. Drop of a .vsix calls it too. */
    export const INSTALL_VSIX = 'forge.plugins.installVsix';
    /** Disable / enable a plugin for the current project only. Arg: plugin id. */
    export const DISABLE_FOR_PROJECT = 'forge.plugins.disableForProject';
    export const ENABLE_FOR_PROJECT = 'forge.plugins.enableForProject';
    /** Reload this project's view so a per-project enablement change applies ("Reload Project"). */
    export const RELOAD_PROJECT = 'forge.plugins.reloadProject';
    /** Recommendations of `.vscode/extensions.json` of the current project (the Plugins window, filtered). */
    export const SHOW_RECOMMENDATIONS = 'forge.plugins.showRecommendations';
    /** The Plugin Profiler: activation time, CPU and memory per plugin of this project's plugin host. */
    export const OPEN_PROFILER = 'forge.plugins.openProfiler';
    /** Record a CPU profile of the plugin host for N seconds (arg: seconds, default 10) and attribute it. */
    export const RECORD_CPU_PROFILE = 'forge.plugins.recordCpuProfile';
    /**
     * Internal (e2e, smoke test): returns the profiler snapshot (`PluginProfilerSnapshot` of
     * @forge/plugins/lib/common/profiler-protocol) of this project's plugin host.
     */
    export const PROFILER_SNAPSHOT = 'forge.plugins.profilerSnapshot';
    /** Internal (smoke test): activate a plugin by id, resolves when its activation finished or failed. */
    export const ACTIVATE = 'forge.plugins.activate';
}

/** Auto-update (stage 7, packages/updater): GitHub Releases feed, zip + sha512, bundle swap on restart. */
export namespace ForgeUpdateCommands {
    /** Check for Updates… (app menu and palette). */
    export const CHECK = 'forge.update.check';
    /** Restart Forge IDE and install the downloaded update. */
    export const RESTART_AND_INSTALL = 'forge.update.restartAndInstall';
}

/** First launch (stage 7, packages/first-run): keymap (WebStorm / VS Code) and theme choice. */
export namespace ForgeFirstRunCommands {
    /** Show the first-run dialog again (palette: "Forge: Choose Keymap and Theme…"). */
    export const SHOW = 'forge.firstRun.show';
}
