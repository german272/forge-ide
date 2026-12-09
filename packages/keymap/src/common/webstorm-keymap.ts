import { ForgeCommands, ForgeProjectCommands, ForgeRunCommands, ForgeTerminalCommands, ForgeTerminalContextKeys, ToolWindowId } from '@forge/core';
import { KeymapArg, KeymapEntry } from './keymap-model.js';

/** Theia 1.77 command ids the keymap binds to (verified in node_modules/@theia/*). */
export namespace TheiaCommandIds {
    /** @theia/core QuickCommandService: the command palette. */
    export const SHOW_COMMANDS = 'workbench.action.showCommands';
    /** @theia/file-search QuickFileOpenService. */
    export const QUICK_FILE_OPEN = 'file-search.openFile';
    /** @theia/editor EditorCommands.SHOW_ALL_OPENED_EDITORS. */
    export const SHOW_ALL_OPENED_EDITORS = 'workbench.action.showAllEditors';
    /** @theia/search-in-workspace. */
    export const SEARCH_IN_WORKSPACE = 'search-in-workspace.open';
    export const REPLACE_IN_WORKSPACE = 'search-in-workspace.replace';
    /** @theia/editor EditorCommands.GO_BACK / GO_FORWARD. */
    export const NAVIGATE_BACK = 'textEditor.commands.go.back';
    export const NAVIGATE_FORWARD = 'textEditor.commands.go.forward';
    /** @theia/terminal TerminalCommands.NEW. */
    export const NEW_TERMINAL = 'terminal:new';
    /** Monaco rename symbol. */
    export const RENAME_SYMBOL = 'editor.action.rename';
    /** @theia/workspace WorkspaceCommands.FILE_RENAME. */
    export const RENAME_FILE = 'file.rename';
    /** @theia/core CommonCommands.OPEN_PREFERENCES. */
    export const OPEN_PREFERENCES = 'preferences:open';
    /** Monaco: duplicate the line (empty selection) or the selection, as WebStorm's Duplicate Line or Selection. */
    export const DUPLICATE_SELECTION = 'editor.action.duplicateSelection';
    /** Monaco: add a cursor at the next occurrence (WebStorm: Add Selection for Next Occurrence). */
    export const ADD_NEXT_OCCURRENCE = 'editor.action.addSelectionToNextFindMatch';
    /** @theia/editor EditorCommands.GOTO_LINE_COLUMN. */
    export const GO_TO_LINE = 'editor.action.gotoLine';
}

/**
 * Command ids of later stages. The owning packages must register exactly these ids
 * (or update the table); until then the entries are documented but not registered.
 */
export namespace KeymapFutureCommands {
    export const FIND_IN_FILES = 'forge.find.inFiles';
    export const REPLACE_IN_FILES = 'forge.find.replaceInFiles';
    /** Implemented in stage 4 (packages/projects): the ids live in @forge/core. */
    export const NEXT_PROJECT = ForgeProjectCommands.NEXT;
    export const PREVIOUS_PROJECT = ForgeProjectCommands.PREVIOUS;
    /** Arg: 1-based project tab number. */
    export const SWITCH_TO_PROJECT = ForgeProjectCommands.SWITCH_TO;
    export const GIT_COMMIT = 'forge.git.commit';
    export const GIT_COMMIT_AND_PUSH = 'forge.git.commitAndPush';
    export const GIT_PUSH = 'forge.git.push';
    export const GIT_UPDATE_PROJECT = 'forge.git.updateProject';
    export const GIT_BRANCHES = 'forge.git.branches';
    export const GIT_ROLLBACK_FILE = 'forge.git.rollbackFile';
    export const DIFF_NEXT_CHANGE = 'forge.diff.nextChange';
    export const DIFF_PREVIOUS_CHANGE = 'forge.diff.previousChange';
    export const DEBUG = 'forge.run.debug';
    /** packages/git CommitViewCommands.SHOW_DIFF: Cmd+D in the Commit tool window's tree. */
    export const COMMIT_VIEW_SHOW_DIFF = 'forge.git.commitView.showDiff';
}

/** Context keys of later stages used in `when` clauses. */
export namespace KeymapFutureContextKeys {
    /** Set by the git package while a diff viewer has focus. */
    export const DIFF_FOCUS = 'forgeDiffFocus';
    /** packages/git CommitViewContextKeys.TREE_FOCUS: the Commit tool window's file tree has focus. */
    export const COMMIT_TREE_FOCUS = 'forgeCommitTreeFocus';
}

/** The Find tool window arrives in stage 2; core's ToolWindowId does not list it yet. */
export const FIND_TOOL_WINDOW: ToolWindowId = 'find';

/** Focus is in a terminal: Theia's own terminals or a Forge terminal (panel / editor tab). */
export const TERMINAL_FOCUS_WHEN = `terminalFocus || ${ForgeTerminalContextKeys.FOCUS}`;

/** Escape returns focus to the editor only from tool windows. */
export const FOCUS_EDITOR_WHEN = `!editorFocus && !terminalFocus && !${ForgeTerminalContextKeys.FOCUS} && !inQuickOpen && !panelFocus`;

function toolWindow(id: string, action: string, window: ToolWindowId, digit: string, stage: number): KeymapEntry {
    return {
        id, action, stage,
        command: ForgeCommands.TOGGLE_TOOL_WINDOW,
        args: window,
        keys: { default: `alt+${digit}`, mac: `cmd+${digit}` },
        winsInTerminal: true
    };
}

function projectByNumber(n: number): KeymapEntry {
    const arg: KeymapArg = n;
    return {
        id: `project.switchTo${n}`,
        action: `Project by number (${n})`,
        command: KeymapFutureCommands.SWITCH_TO_PROJECT,
        args: arg,
        keys: { default: `ctrl+alt+${n}`, mac: `cmd+alt+${n}` },
        stage: 4,
        note: n === 1 ? 'No JetBrains default exists; macOS uses ⌥⌘ by the Ctrl→Cmd rule.' : undefined
    };
}

/**
 * The WebStorm keymap: one entry per row of «Горячие клавиши» in docs/spec.md
 * (rows with several shortcuts or a 1…9 range expand into several entries).
 */
export const WEBSTORM_KEYMAP: readonly KeymapEntry[] = [
    {
        id: 'searchEverywhere',
        action: 'Search Everywhere',
        command: ForgeCommands.SEARCH_EVERYWHERE,
        fallbackCommand: TheiaCommandIds.QUICK_FILE_OPEN,
        keys: { default: 'shift shift', mac: 'shift shift' },
        trigger: 'double-shift',
        stage: 1
    },
    {
        id: 'findAction',
        action: 'Find Action',
        command: TheiaCommandIds.SHOW_COMMANDS,
        keys: { default: 'ctrl+shift+a', mac: 'cmd+shift+a' },
        stage: 1
    },
    {
        id: 'goToFile',
        action: 'Go to File',
        command: TheiaCommandIds.QUICK_FILE_OPEN,
        keys: { default: 'ctrl+shift+n', mac: 'cmd+shift+o' },
        stage: 1
    },
    {
        id: 'recentFiles',
        action: 'Recent Files',
        command: TheiaCommandIds.SHOW_ALL_OPENED_EDITORS,
        keys: { default: 'ctrl+e', mac: 'cmd+e' },
        stage: 1,
        note: 'Theia has no recent-files popup: shows the opened editors for now.'
    },
    {
        id: 'findInFiles',
        action: 'Find in Files',
        command: KeymapFutureCommands.FIND_IN_FILES,
        fallbackCommand: TheiaCommandIds.SEARCH_IN_WORKSPACE,
        keys: { default: 'ctrl+shift+f', mac: 'cmd+shift+f' },
        stage: 2
    },
    {
        id: 'replaceInFiles',
        action: 'Replace in Files',
        command: KeymapFutureCommands.REPLACE_IN_FILES,
        fallbackCommand: TheiaCommandIds.REPLACE_IN_WORKSPACE,
        keys: { default: 'ctrl+shift+r', mac: 'cmd+shift+r' },
        stage: 2
    },
    toolWindow('toolWindow.find', 'Find tool window', FIND_TOOL_WINDOW, '3', 2),
    {
        id: 'find.nextOccurrence',
        action: 'Next occurrence (Find window)',
        command: 'forge.find.nextOccurrence',
        keys: { default: 'ctrl+alt+down', mac: 'cmd+alt+down' },
        stage: 2
    },
    {
        id: 'find.previousOccurrence',
        action: 'Previous occurrence (Find window)',
        command: 'forge.find.previousOccurrence',
        keys: { default: 'ctrl+alt+up', mac: 'cmd+alt+up' },
        stage: 2
    },
    {
        id: 'navigateBack',
        action: 'Navigate Back',
        command: TheiaCommandIds.NAVIGATE_BACK,
        keys: { default: 'ctrl+alt+left', mac: 'cmd+[' },
        stage: 1
    },
    {
        id: 'navigateForward',
        action: 'Navigate Forward',
        command: TheiaCommandIds.NAVIGATE_FORWARD,
        keys: { default: 'ctrl+alt+right', mac: 'cmd+]' },
        stage: 1
    },
    {
        id: 'project.next',
        action: 'Next project (recent order)',
        command: KeymapFutureCommands.NEXT_PROJECT,
        keys: { default: 'ctrl+tab', mac: 'ctrl+tab' },
        stage: 4,
        note: 'macOS keeps ⌃Tab, as the JetBrains Switcher does.'
    },
    {
        id: 'project.previous',
        action: 'Previous project (recent order)',
        command: KeymapFutureCommands.PREVIOUS_PROJECT,
        keys: { default: 'ctrl+shift+tab', mac: 'ctrl+shift+tab' },
        stage: 4
    },
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(projectByNumber),
    toolWindow('toolWindow.project', 'Project tool window', ToolWindowId.PROJECT, '1', 1),
    toolWindow('toolWindow.commit', 'Commit tool window', ToolWindowId.COMMIT, '0', 5),
    toolWindow('toolWindow.gitLog', 'Git (Log) tool window', ToolWindowId.GIT_LOG, '9', 6),
    toolWindow('toolWindow.structure', 'Structure tool window', ToolWindowId.STRUCTURE, '7', 1),
    toolWindow('toolWindow.problems', 'Problems tool window', ToolWindowId.PROBLEMS, '6', 1),
    {
        id: 'toolWindow.terminal',
        action: 'Terminal: show / hide',
        command: ForgeCommands.TOGGLE_TOOL_WINDOW,
        args: ToolWindowId.TERMINAL,
        keys: { default: 'alt+f12', mac: 'alt+f12' },
        winsInTerminal: true,
        stage: 1
    },
    {
        id: 'toolWindow.terminal.backquote',
        action: 'Terminal: show / hide (alternative)',
        command: ForgeCommands.TOGGLE_TOOL_WINDOW,
        args: ToolWindowId.TERMINAL,
        keys: { default: 'ctrl+`', mac: 'ctrl+`' },
        winsInTerminal: true,
        stage: 1,
        note: 'macOS keeps ⌃ + backquote: ⌘ + backquote cycles windows in macOS.'
    },
    {
        id: 'terminal.next',
        action: 'Terminal: next tab',
        command: ForgeTerminalCommands.NEXT,
        keys: { default: 'alt+right', mac: 'cmd+shift+]' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3,
        note: 'JetBrains "Select Next Tab"; macOS ⌘⇧] (⌃→ switches Spaces).'
    },
    {
        id: 'terminal.previous',
        action: 'Terminal: previous tab',
        command: ForgeTerminalCommands.PREVIOUS,
        keys: { default: 'alt+left', mac: 'cmd+shift+[' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3
    },
    {
        id: 'terminal.new',
        action: 'Terminal: new tab',
        command: ForgeTerminalCommands.NEW,
        fallbackCommand: TheiaCommandIds.NEW_TERMINAL,
        keys: { default: 'ctrl+shift+t', mac: 'cmd+t' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3,
        note: 'JetBrains terminal "New Session"; outside the terminal the default binding stays.'
    },
    {
        id: 'terminal.splitRight',
        action: 'Terminal: split right',
        command: ForgeTerminalCommands.SPLIT_RIGHT,
        keys: { default: 'ctrl+shift+d', mac: 'cmd+shift+d' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3
    },
    {
        id: 'terminal.find',
        action: 'Terminal: find in output',
        command: ForgeTerminalCommands.FIND,
        keys: { default: 'ctrl+f', mac: 'cmd+f' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3
    },
    {
        id: 'terminal.previousCommand',
        action: 'Terminal: previous command',
        command: ForgeTerminalCommands.PREVIOUS_COMMAND,
        keys: { default: 'ctrl+up', mac: 'cmd+up' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3,
        note: 'Shell integration (OSC 133): scrolls to the prompt of the previous command.'
    },
    {
        id: 'terminal.nextCommand',
        action: 'Terminal: next command',
        command: ForgeTerminalCommands.NEXT_COMMAND,
        keys: { default: 'ctrl+down', mac: 'cmd+down' },
        when: TERMINAL_FOCUS_WHEN,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3
    },
    {
        id: 'terminal.escapeToEditor',
        action: 'Terminal: Escape returns focus to the editor',
        command: ForgeTerminalCommands.ESCAPE_TO_EDITOR,
        keys: { default: 'escape', mac: 'escape' },
        when: `${ForgeTerminalContextKeys.FOCUS} && !${ForgeTerminalContextKeys.ALT_SCREEN}`,
        conflicts: 'layer',
        winsInTerminal: true,
        stage: 3,
        note: 'The panel stays open. Full-screen apps (vim, less) keep Escape.'
    },
    {
        id: 'terminal.hidePanel',
        action: 'Terminal: second Escape hides the panel',
        command: ForgeTerminalCommands.HIDE_PANEL,
        note: 'Armed for 3 s by the first Escape; works with no editor open too.',
        keys: { default: 'escape', mac: 'escape' },
        when: ForgeTerminalContextKeys.ESC_ARMED,
        conflicts: 'layer',
        stage: 3
    },
    {
        id: 'hideAllToolWindows',
        action: 'Hide all tool windows',
        command: ForgeCommands.HIDE_ALL_TOOL_WINDOWS,
        keys: { default: 'ctrl+shift+f12', mac: 'cmd+shift+f12' },
        winsInTerminal: true,
        stage: 1
    },
    {
        id: 'focusEditor',
        action: 'Return focus to the editor',
        command: ForgeCommands.FOCUS_EDITOR,
        keys: { default: 'escape', mac: 'escape' },
        when: FOCUS_EDITOR_WHEN,
        trigger: 'unhandled-escape',
        conflicts: 'layer',
        stage: 1,
        note: 'Fires only if no dialog, popup, tree search or the terminal consumed Escape.'
    },
    {
        id: 'git.commit',
        action: 'Commit',
        command: KeymapFutureCommands.GIT_COMMIT,
        keys: { default: 'ctrl+k', mac: 'cmd+k' },
        stage: 5
    },
    {
        id: 'git.commitAndPush',
        action: 'Commit and Push',
        command: KeymapFutureCommands.GIT_COMMIT_AND_PUSH,
        keys: { default: 'ctrl+alt+k', mac: 'cmd+alt+k' },
        stage: 5
    },
    {
        id: 'git.push',
        action: 'Push',
        command: KeymapFutureCommands.GIT_PUSH,
        keys: { default: 'ctrl+shift+k', mac: 'cmd+shift+k' },
        stage: 5
    },
    {
        id: 'git.updateProject',
        action: 'Update Project (pull)',
        command: KeymapFutureCommands.GIT_UPDATE_PROJECT,
        keys: { default: 'ctrl+t', mac: 'cmd+t' },
        stage: 5
    },
    {
        id: 'git.branches',
        action: 'Branches',
        command: KeymapFutureCommands.GIT_BRANCHES,
        keys: { default: 'ctrl+shift+`', mac: 'ctrl+shift+`' },
        stage: 5,
        note: 'macOS keeps ⌃⇧ + backquote: ⌘⇧ + backquote cycles windows in macOS. Least certain macOS mapping.'
    },
    {
        id: 'git.rollbackFile',
        action: 'Rollback changes in file',
        command: KeymapFutureCommands.GIT_ROLLBACK_FILE,
        keys: { default: 'ctrl+alt+z', mac: 'cmd+alt+z' },
        stage: 5
    },
    {
        id: 'diff.nextChange',
        action: 'Diff: next change',
        command: KeymapFutureCommands.DIFF_NEXT_CHANGE,
        keys: { default: 'f7', mac: 'f7' },
        when: KeymapFutureContextKeys.DIFF_FOCUS,
        conflicts: 'layer',
        stage: 5
    },
    {
        id: 'diff.previousChange',
        action: 'Diff: previous change',
        command: KeymapFutureCommands.DIFF_PREVIOUS_CHANGE,
        keys: { default: 'shift+f7', mac: 'shift+f7' },
        when: KeymapFutureContextKeys.DIFF_FOCUS,
        conflicts: 'layer',
        stage: 5
    },
    {
        id: 'run.run',
        action: 'Run',
        command: ForgeRunCommands.RUN,
        keys: { default: 'shift+f10', mac: 'ctrl+r' },
        stage: 3
    },
    {
        id: 'run.debug',
        action: 'Debug',
        command: KeymapFutureCommands.DEBUG,
        keys: { default: 'shift+f9', mac: 'ctrl+d' },
        stage: 3,
        note: 'The spec gives debugging no stage; assumed together with run configurations.'
    },
    {
        id: 'run.stop',
        action: 'Stop',
        command: ForgeRunCommands.STOP,
        keys: { default: 'ctrl+f2', mac: 'cmd+f2' },
        stage: 3
    },
    {
        id: 'rename.symbol',
        action: 'Rename (symbol in editor)',
        command: TheiaCommandIds.RENAME_SYMBOL,
        keys: { default: 'shift+f6', mac: 'shift+f6' },
        when: 'editorHasRenameProvider && editorTextFocus && !editorReadonly',
        stage: 1
    },
    {
        id: 'rename.file',
        action: 'Rename (file in the project tree)',
        command: TheiaCommandIds.RENAME_FILE,
        keys: { default: 'shift+f6', mac: 'shift+f6' },
        when: 'filesExplorerFocus',
        stage: 1
    },
    {
        id: 'editor.duplicate',
        action: 'Duplicate line or selection',
        command: TheiaCommandIds.DUPLICATE_SELECTION,
        keys: { default: 'ctrl+d', mac: 'cmd+d' },
        when: 'editorTextFocus && !editorReadonly',
        stage: 1,
        note: 'Replaces VS Code\'s Cmd+D (next occurrence), which moves to Ctrl+G / Alt+J as in WebStorm.'
    },
    {
        id: 'commit.showDiff',
        action: 'Show Diff (Commit tool window)',
        command: KeymapFutureCommands.COMMIT_VIEW_SHOW_DIFF,
        keys: { default: 'ctrl+d', mac: 'cmd+d' },
        when: KeymapFutureContextKeys.COMMIT_TREE_FOCUS,
        stage: 5
    },
    {
        id: 'editor.addNextOccurrence',
        action: 'Add selection for next occurrence',
        command: TheiaCommandIds.ADD_NEXT_OCCURRENCE,
        keys: { default: 'alt+j', mac: 'ctrl+g' },
        when: 'editorFocus',
        stage: 1
    },
    {
        id: 'editor.goToLine',
        action: 'Go to line',
        command: TheiaCommandIds.GO_TO_LINE,
        keys: { default: 'ctrl+g', mac: 'cmd+l' },
        when: 'editorFocus',
        stage: 1
    },
    {
        id: 'settings',
        action: 'Settings',
        command: TheiaCommandIds.OPEN_PREFERENCES,
        keys: { default: 'ctrl+alt+s', mac: 'cmd+,' },
        stage: 1
    }
];
