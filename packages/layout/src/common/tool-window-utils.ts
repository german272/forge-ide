/** Small pure helpers around tool window ids, command arguments and bottom panel tabs. */

/** The tool window id passed to `forge.toolWindow.toggle`: a string, or the first element of an argument array. */
export function toolWindowIdFromArgs(args: readonly unknown[]): string | undefined {
    const first = args[0];
    if (typeof first === 'string') {
        return first;
    }
    if (Array.isArray(first) && typeof first[0] === 'string') {
        return first[0];
    }
    return undefined;
}

/** Whether a keybinding's `args` address the given tool window (`'project'` or `['project']`). */
export function keybindingTargetsToolWindow(args: unknown, id: string): boolean {
    return args === id || (Array.isArray(args) && args[0] === id);
}

/** Theia names terminal widgets `terminal-<n>` (and task terminals `terminal-<something>`). */
export function isTerminalWidgetId(widgetId: string): boolean {
    return widgetId.startsWith('terminal-');
}

/** A DOM-id-safe form of a tool window id, e.g. for `#forge-stripe-button-<id>` in e2e tests. */
export function domSafeId(id: string): string {
    return id.replace(/[^A-Za-z0-9_-]/g, '-');
}

export interface BottomTabsView {
    /** Per tab: hidden because it belongs to another tool window than the current tab. */
    readonly foreign: boolean[];
    /** Only one tab of the current tool window is left, so the header shows the title alone. */
    readonly single: boolean;
}

/**
 * The bottom panel shows one tool window at a time, like WebStorm: tabs of other tool windows
 * are hidden, tabs of the current one (several terminals) stay.
 */
export function bottomTabsView(toolWindowIds: readonly (string | undefined)[], currentIndex: number): BottomTabsView {
    const current = currentIndex >= 0 ? toolWindowIds[currentIndex] : undefined;
    const foreign = toolWindowIds.map((id, index) => current === undefined ? index !== currentIndex : id !== current);
    const shown = foreign.filter(isForeign => !isForeign).length;
    return { foreign, single: shown <= 1 };
}
