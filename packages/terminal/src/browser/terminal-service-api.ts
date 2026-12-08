import type { Event } from '@theia/core/lib/common/event';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import type { ProjectScript, ShellProfile } from '../common/terminal-protocol.js';
import type { SplitOrientation, TerminalActivity, TerminalSession, TerminalTab } from '../common/terminal-types.js';

/**
 * The frontend hub of Forge terminals (implemented in `service/`). The strip (`strip/`), the panel
 * (`panel/`) and the in-terminal features (`xterm/`) only talk to the terminals through this API.
 * Everything here is cheap at startup: no xterm is created until a terminal is shown.
 */
export const ForgeTerminalService = Symbol('ForgeTerminalService');
export interface ForgeTerminalService {
    /** Model changed: tabs, sessions, activity, badges, names, active tab, scripts. */
    readonly onDidChange: Event<void>;
    /** A session got its Theia TerminalWidget (created lazily on first show). */
    readonly onDidCreateWidget: Event<{ readonly sessionId: string; readonly widget: TerminalWidget }>;
    /** A command finished in a session (after the model was updated). */
    readonly onDidFinishCommand: Event<{ readonly sessionId: string; readonly exitCode: number | undefined; readonly durationMs: number }>;
    /**
     * Every `commandFinished` this frontend receives, of any project (the backend broadcasts shell events to
     * all frontends): the active project reports failures of background / hibernated projects (red dot).
     * `own` = the process belongs to this service's project.
     */
    readonly onDidFinishAnyCommand: Event<FinishedAnyCommand>;
    /** A command runs in some terminal of this project (busy: no automatic hibernation). Changes fire onDidChange. */
    readonly hasRunningCommand: boolean;

    /** Strip order. */
    readonly tabs: readonly TerminalTab[];
    readonly activeTabId: string | undefined;
    getTab(tabId: string): TerminalTab | undefined;
    getSession(sessionId: string): TerminalSession | undefined;
    /** Aggregate indicator of a tab: error > running > success > idle > stopped. */
    tabActivity(tabId: string): TerminalActivity;
    /** Tab that contains the session. */
    tabOf(sessionId: string): TerminalTab | undefined;

    /** Project scripts in the user's order (pinned first). */
    readonly scripts: readonly ProjectScript[];
    readonly profiles: readonly ShellProfile[];

    /** New tab with one shell session (from the warm pool when possible), activated unless `activate: false`. */
    createTab(options?: { readonly cwd?: string; readonly profile?: string; readonly activate?: boolean; readonly focus?: boolean }): Promise<TerminalTab>;
    /**
     * Shows the panel on the tab and focuses its active session (strip click). Records
     * ForgeMeasure.TerminalPanelOpen from `startTime` (event.timeStamp of the click) when the panel opens.
     */
    activateTab(tabId: string, options?: { readonly focus?: boolean; readonly startTime?: number }): Promise<void>;
    /** Strip click semantics: on the active tab while the panel is visible → hide the panel; otherwise activateTab. */
    toggleTab(tabId: string, startTime?: number): Promise<void>;
    closeTab(tabId: string): Promise<void>;
    closeOtherTabs(tabId: string): Promise<void>;
    /** Pins the name (no more auto names). Empty name → back to auto. */
    renameTab(tabId: string, name: string): void;
    /** Restarts every session of the tab (kills the process, new shell in the same cwd, reruns a script / restored command). */
    restartTab(tabId: string): Promise<void>;
    /** Restarts one pane of a tab (the grey pane's "▶ Restart"). */
    restartSession(sessionId: string): Promise<void>;
    /** Restarts all `needsRestart` sessions ("Restart all"). */
    restartAll(): Promise<void>;
    nextTab(): Promise<void>;
    previousTab(): Promise<void>;
    /** Clears the badge (the panel calls it when it shows a tab). */
    clearBadge(tabId: string): void;

    /**
     * Runs a script in its own named tab; an existing tab of the same script is shown instead of a
     * duplicate. `restart: true` (Shift+click) restarts it.
     */
    runScript(scriptId: string, options?: { readonly restart?: boolean }): Promise<TerminalTab>;
    /**
     * Runs a command that is not a project script the way scripts run: its own named tab, reused by
     * `task.id` (run again in the same shell when finished), ✓ / ✕ when it ends.
     */
    runTask(task: TerminalTask, options?: { readonly restart?: boolean }): Promise<TerminalTab>;
    /** Interrupts (Ctrl+C) a running script's terminal; the tab stays. */
    stopScript(scriptId: string): Promise<void>;
    /** Scripts pinned by the user (shown first, never folded into the "more" menu). */
    readonly pinnedScriptIds: readonly string[];
    /** Persists a new order / pinned set of script buttons. */
    setScriptOrder(scriptIds: readonly string[], pinned: readonly string[]): void;

    /** Splits the session: a new shell in the same cwd next to it (`horizontal` = right, `vertical` = down). */
    splitSession(sessionId: string, orientation: SplitOrientation): Promise<TerminalSession>;
    /** Closes one pane of a split (closing the last pane closes the tab). */
    closeSession(sessionId: string): Promise<void>;
    /** Saves new split sizes after the user dragged a split handle. */
    setSplitSizes(tabId: string, path: readonly number[], sizes: readonly number[]): void;
    setActiveSession(sessionId: string): void;

    /** The session's TerminalWidget, created and attached to its process on first call (lazy xterm). */
    getWidget(sessionId: string): Promise<TerminalWidget>;
    /** Already created widget, if any. */
    findWidget(sessionId: string): TerminalWidget | undefined;
    /** Session of a widget (e.g. the focused one). */
    sessionOfWidget(widget: TerminalWidget): string | undefined;

    /** Panel height for the current project (px), persisted with the restore state. */
    panelHeight: number | undefined;

    /** Releases this project's warm shells (before hibernation); running terminals stay. */
    releaseWarm(): Promise<void>;
    /** Persists the terminals now (before hibernation / when main asks), without stopping the service. */
    flushState(): void;
    /** Kills every shell of the project with this root and releases its warm shells (project closed). */
    killProject(root: string): Promise<void>;
}

export interface TerminalTask {
    /** Stable id, e.g. `forge:install-dependencies`; a script tab with this id is reused. */
    readonly id: string;
    /** Tab name, e.g. `install`. */
    readonly name: string;
    readonly cwd: string;
    readonly command: string;
}

export interface FinishedAnyCommand {
    /** Normalized root of the project whose shell ran the command; undefined for shells started without one. */
    readonly projectRoot: string | undefined;
    readonly exitCode: number | undefined;
    /** The process belongs to this service's project. */
    readonly own: boolean;
}

/**
 * The panel widget's control surface (implemented in `panel/`), used by the service and commands
 * without importing the panel's (lazy) implementation.
 */
export const ForgeTerminalPanelController = Symbol('ForgeTerminalPanelController');
export interface ForgeTerminalPanelController {
    readonly isVisible: boolean;
    readonly onDidChangeVisibility: Event<boolean>;
    /** Shows the panel on a tab (focus = into its active session). `startTime` starts ForgeMeasure.TerminalPanelOpen. */
    show(tabId: string, options?: { readonly focus?: boolean; readonly startTime?: number }): Promise<void>;
    /** Hides the panel. `startTime` starts ForgeMeasure.TerminalPanelHide. */
    hide(startTime?: number): Promise<void>;
    /** Focuses the active session if the panel is visible. */
    focus(): void;
}

/** DOM contracts used by e2e tests and benchmarks (keep in sync with e2e/stage3-terminal.e2e.ts). */
export namespace TerminalDom {
    /** Strip root inside #forge-status-strip-host. */
    export const STRIP_ID = 'forge-terminal-strip';
    /** Strip button: `.forge-terminal-strip-item[data-tab-id][data-activity]` with text = tab name. */
    export const STRIP_ITEM_CLASS = 'forge-terminal-strip-item';
    export const STRIP_BADGE_CLASS = 'forge-terminal-strip-badge';
    export const STRIP_ADD_ID = 'forge-terminal-strip-add';
    /** Panel widget id (also the Theia widget id registered as the Terminal tool window). */
    export const PANEL_ID = 'forge-terminal-panel';
    /** Panel tab: `.forge-terminal-panel-tab[data-tab-id]`. */
    export const PANEL_TAB_CLASS = 'forge-terminal-panel-tab';
    /** Pane of a split: `.forge-terminal-session[data-session-id]` containing the xterm. */
    export const SESSION_CLASS = 'forge-terminal-session';
    /** "▶ Restart" on a grey restored session and "Restart all" in the header. */
    export const RESTART_CLASS = 'forge-terminal-restart';
    export const RESTART_ALL_CLASS = 'forge-terminal-restart-all';
}

/**
 * Test hook (e2e, benchmarks): `window.__forgeTerminalTest`, installed by the service. Lets tests read
 * terminal text, which a WebGL-rendered xterm does not put into the DOM.
 */
export interface ForgeTerminalTestHook {
    /** Visible + scrollback text of the session's xterm ('' if no widget yet). */
    bufferText(sessionId: string): string;
    /** Snapshot of the model. */
    tabs(): readonly TerminalTab[];
    sessions(): readonly TerminalSession[];
    /** Sends text to the session's process (as if typed). */
    send(sessionId: string, text: string): Promise<void>;
}
