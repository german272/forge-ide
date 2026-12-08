/**
 * Shared data model of Forge terminals (pure, no Theia imports). The frontend service owns the
 * live model; the strip and the panel render it; the restore state is a serialized form of it.
 *
 *   strip button  = TerminalTab  (one per tab; indicator = aggregate of its sessions)
 *   split pane    = TerminalSession (one shell / script process each), arranged by SplitNode
 */

/**
 * Indicator of a session or a tab:
 * - idle: shell waits at the prompt (●);
 * - running: a command runs (◉, pulses);
 * - success / error: the last command finished with exit code 0 / non-zero (✓ / ✕ red);
 * - stopped: no process (restored long-running command not restarted yet, or the shell exited): grey.
 */
export type TerminalActivity = 'idle' | 'running' | 'success' | 'error' | 'stopped';

export type SessionKind = 'shell' | 'script';

export interface TerminalSession {
    /** Stable Forge id (survives restarts of the IDE), e.g. `s7`. */
    readonly id: string;
    readonly kind: SessionKind;
    /** Theia terminal process id (TerminalWidget.start(id) attaches to it); undefined while stopped. */
    readonly processId?: number;
    readonly activity: TerminalActivity;
    /** Absolute path; updated from OSC 7 when the shell reports it. */
    readonly cwd: string;
    /** Shell executable / profile id it was started with (undefined = default shell). */
    readonly profile?: string;
    /** Command running now, or the last one (from shell integration). */
    readonly command?: string;
    readonly exitCode?: number;
    /** Date.now() when the current / last command started. */
    readonly commandStartedAt?: number;
    /** For kind 'script': the ProjectScript.id it runs. */
    readonly scriptId?: string;
    /**
     * Restored after an IDE restart while a long-running command (dev, watch) was running in it:
     * shown grey with "▶ Restart"; the command is in `command`.
     */
    readonly needsRestart?: boolean;
}

export type SplitOrientation = 'horizontal' | 'vertical';

/** Layout of the sessions inside a tab. `horizontal` = side by side (split right), `vertical` = stacked (split down). */
export type SplitNode =
    | { readonly kind: 'leaf'; readonly sessionId: string }
    | { readonly kind: 'split'; readonly orientation: SplitOrientation; readonly children: readonly SplitNode[]; readonly sizes?: readonly number[] };

export interface TerminalTab {
    /** Stable Forge id, e.g. `t3`. */
    readonly id: string;
    /** Shown on the strip button and the panel tab. Auto from the running command unless `nameLocked`. */
    readonly name: string;
    /** Renamed by the user (or a script tab): auto names no longer change it. */
    readonly nameLocked: boolean;
    readonly layout: SplitNode;
    /** Session that gets focus when the tab is shown. */
    readonly activeSessionId: string;
    /** A command finished while the panel was hidden (or another tab was shown): badge on the strip button. */
    readonly badge: boolean;
}

/** Serialized per project (workspace root) in the frontend StorageService; versioned. */
export interface TerminalRestoreState {
    readonly version: 1;
    readonly tabs: readonly TerminalTab[];
    readonly sessions: readonly TerminalSession[];
    readonly activeTabId?: string;
    /** Panel height in px (per project). */
    readonly panelHeight?: number;
}
