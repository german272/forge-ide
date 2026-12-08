/**
 * Pure state of the terminal panel (no Theia imports): the Esc / auto-hide / maximize state
 * machine, the choice of the start of the show / hide measures, and the header's script buttons
 * (order, pinning, overflow). The panel controller feeds it DOM and shell events and performs the
 * returned effects.
 */

export interface PanelState {
    readonly visible: boolean;
    /** The bottom area is maximized (covers the editor region). */
    readonly maximized: boolean;
    /** The panel was maximized when it got hidden: maximize again on the next show. */
    readonly restoreMaximized: boolean;
    /** Esc just moved focus from the terminal to the editor: the next Esc hides the panel. */
    readonly escArmed: boolean;
}

export const INITIAL_PANEL_STATE: PanelState = { visible: false, maximized: false, restoreMaximized: false, escArmed: false };

/** How long a second Esc in the editor still hides the panel. */
export const ESC_ARM_MS = 3000;

export type PanelEvent =
    | { readonly type: 'shown' }
    | { readonly type: 'hidden' }
    | { readonly type: 'maximizeChanged'; readonly maximized: boolean }
    /** Esc pressed in a terminal; `altScreen` = a full-screen app (vim, less, htop) owns the screen. */
    | { readonly type: 'escapeInTerminal'; readonly altScreen: boolean }
    /** Focus moved into an editor; `byEscape` = it was the panel's own Esc that moved it. */
    | { readonly type: 'editorFocused'; readonly byEscape: boolean }
    | { readonly type: 'escapeInEditor' }
    /** Any other key, a focus change elsewhere, or the arm timeout: the second Esc no longer hides. */
    | { readonly type: 'disarm' };

export type PanelEffect =
    /** Move focus to the editor, keep the panel open. */
    | 'focusEditor'
    /** Let the key reach the terminal application. */
    | 'passToTerminal'
    | 'hidePanel'
    | 'maximize'
    | 'unmaximize';

export interface PanelOptions {
    /** Preference forge.terminal.autoHide: hide the panel when focus moves to the editor. */
    readonly autoHide: boolean;
}

export interface PanelTransition {
    readonly state: PanelState;
    readonly effects: readonly PanelEffect[];
}

function next(state: PanelState, patch: Partial<PanelState>, effects: readonly PanelEffect[] = []): PanelTransition {
    const changed = (Object.keys(patch) as (keyof PanelState)[]).some(key => patch[key] !== state[key]);
    return { state: changed ? { ...state, ...patch } : state, effects };
}

export function reducePanel(state: PanelState, event: PanelEvent, options: PanelOptions): PanelTransition {
    switch (event.type) {
        case 'shown':
            return state.restoreMaximized && !state.maximized
                ? next(state, { visible: true, restoreMaximized: false, escArmed: false }, ['maximize'])
                : next(state, { visible: true, restoreMaximized: false, escArmed: false });
        case 'hidden':
            // A maximized bottom area that gets hidden would leave Theia's maximize overlay behind.
            return state.maximized
                ? next(state, { visible: false, escArmed: false, restoreMaximized: true }, ['unmaximize'])
                : next(state, { visible: false, escArmed: false });
        case 'maximizeChanged':
            return next(state, { maximized: event.maximized });
        case 'escapeInTerminal':
            if (event.altScreen) {
                return next(state, {}, ['passToTerminal']);
            }
            return next(state, { escArmed: false }, ['focusEditor']);
        case 'editorFocused':
            if (!state.visible) {
                return next(state, { escArmed: false });
            }
            if (options.autoHide) {
                return next(state, { escArmed: false }, ['hidePanel']);
            }
            return next(state, { escArmed: event.byEscape });
        case 'escapeInEditor':
            return state.escArmed && state.visible
                ? next(state, { escArmed: false }, ['hidePanel'])
                : next(state, { escArmed: false });
        case 'disarm':
            return next(state, { escArmed: false });
    }
}

// ---------------------------------------------------------------------------------- measures

/** A `forge:tool-window-toggle` mark as seen by the panel. */
export interface ToggleMarkInfo {
    readonly startTime: number;
    readonly toolWindowId: string | undefined;
}

/** A toggle mark older than this did not cause the current show / hide. */
export const TOGGLE_MARK_MAX_AGE_MS = 1000;

/**
 * Start of a show / hide measure: the explicit start (strip click timeStamp, command start) if
 * given, else the latest toggle mark of the terminal tool window if it is recent and not used by
 * a previous measure. Undefined = the change was not caused by a user action we can time.
 */
export function measureStart(explicit: number | undefined, mark: ToggleMarkInfo | undefined, now: number, lastConsumedMark: number, toolWindowId: string): number | undefined {
    if (explicit !== undefined) {
        return explicit;
    }
    if (mark && mark.toolWindowId === toolWindowId && mark.startTime > lastConsumedMark && now - mark.startTime <= TOGGLE_MARK_MAX_AGE_MS) {
        return mark.startTime;
    }
    return undefined;
}

/** The shell printed its prompt: some line of the buffer has visible text. */
export function hasVisibleText(lines: readonly string[]): boolean {
    return lines.some(line => line.trim().length > 0);
}

// ------------------------------------------------------------------------------ script buttons

export interface ScriptOrder {
    readonly order: readonly string[];
    readonly pinned: readonly string[];
}

/** Ids in display order: pinned first (in their order), then the rest, both as in `ids`. */
export function sortScripts(ids: readonly string[], pinned: readonly string[]): string[] {
    const pinnedSet = new Set(pinned);
    return [...ids.filter(id => pinnedSet.has(id)), ...ids.filter(id => !pinnedSet.has(id))];
}

export function togglePin(ids: readonly string[], pinned: readonly string[], id: string): ScriptOrder {
    const nextPinned = pinned.includes(id) ? pinned.filter(entry => entry !== id) : [...pinned, id];
    return { order: sortScripts(ids, nextPinned), pinned: nextPinned };
}
