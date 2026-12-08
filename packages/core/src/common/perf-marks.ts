/**
 * Names of `performance.mark` entries Forge records in the renderer.
 * The benchmark harness reads them back by these exact names.
 */
export const ForgeMark = {
    FrontendInit: 'forge:frontend-init',
    FrontendStart: 'forge:frontend-start',
    LayoutReady: 'forge:layout-ready',
    WorkspaceReady: 'forge:workspace-ready'
} as const;

export type ForgeMarkName = typeof ForgeMark[keyof typeof ForgeMark];

export const ALL_FORGE_MARKS: readonly ForgeMarkName[] = Object.values(ForgeMark);

/**
 * Names of `performance.measure` entries for interactive operations with a budget (stage 2+).
 * The feature records a measure each time the operation happens; the benchmark reads the latest one.
 * Start = the user action (event.timeStamp or the command start), end = result painted (after rAF).
 */
export const ForgeMeasure = {
    /** Tree: click/keypress on a folder → its children rendered. Budget 100 ms for 10 000 files. */
    TreeExpand: 'forge:tree-expand',
    /** Find in Files: command invoked → popup visible with focus in the field. Budget 50 ms. */
    SearchPopupOpen: 'forge:search-popup-open',
    /** Find in Files: query sent (after debounce) → first result row painted. Budget 150 ms. */
    SearchFirstResults: 'forge:search-first-results',
    /** Find in Files: query sent → search finished, all results counted. Budget 1 s on the reference project. */
    SearchComplete: 'forge:search-complete',
    /**
     * Terminal panel: user action (strip click, Alt+F12 / Ctrl+backquote, command) → panel visible with
     * focus in the terminal, painted. Budget 50 ms. Start = the latest ForgeInteractionMark.ToolWindowToggle
     * or the strip click's event.timeStamp.
     */
    TerminalPanelOpen: 'forge:terminal-panel-open',
    /** Terminal panel: user action → panel hidden, painted. Budget 50 ms. */
    TerminalPanelHide: 'forge:terminal-panel-hide',
    /**
     * First terminal: click on the strip button of the project's first (pre-warmed) terminal → shell prompt
     * visible in it. Proves the first terminal does not wait for the shell to start.
     */
    TerminalFirstPrompt: 'forge:terminal-first-prompt',
    /**
     * Project tabs (stage 4): user action in the old project's view (tab click, Ctrl+Tab, Ctrl+Alt+N) → the
     * warm project's view painted. Recorded in the newly shown view; `detail: ProjectMeasureDetail`.
     * Budget 100 ms.
     */
    ProjectSwitch: 'forge:project-switch',
    /** Project tabs: user action → the hibernated project's new view interactive. Budget 1.5 s. */
    ProjectWake: 'forge:project-wake',
    /**
     * Git (stage 5): a file saved in the editor → the new git status of that file applied in the frontend
     * model and painted (rAF). Start = the save (`onDidSaveTextDocument` time), end = the frame after the
     * status that includes the saved file arrived. Budget 300 ms.
     */
    GitStatusAfterSave: 'forge:git-status-after-save',
    /**
     * Git Log (stage 6): the Log tab asks for its first page → the first 500 commits with the graph are in
     * the virtualized list and painted (rAF). Recorded on each (re)load of the first page; budget 300 ms.
     */
    GitLogFirstPage: 'forge:git-log-first-page'
} as const;

export type ForgeMeasureName = typeof ForgeMeasure[keyof typeof ForgeMeasure];

/**
 * Marks of user interactions that a feature package can use as the start of its ForgeMeasure when the
 * action itself is handled by another package (e.g. layout handles Alt+F12, terminal paints the panel).
 */
export const ForgeInteractionMark = {
    /** Recorded by layout's ToolWindowManager when a toggle starts; `detail: { id, source }`. */
    ToolWindowToggle: 'forge:tool-window-toggle'
} as const;

export interface ToolWindowToggleDetail {
    readonly id: string;
    readonly source: 'button' | 'command';
}

/**
 * `detail` of ForgeMeasure.ProjectSwitch / ProjectWake. The action happens in another renderer (another
 * view), so the duration is computed from epoch times and stored here; the measure's own start is clamped
 * to the view's time origin.
 */
export interface ProjectMeasureDetail {
    readonly projectId: string;
    /** Epoch ms of the user action in the previous view. */
    readonly startedAt: number;
    readonly durationMs: number;
}
