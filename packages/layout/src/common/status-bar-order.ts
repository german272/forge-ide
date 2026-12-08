/**
 * Order of status bar entries (pure logic). Theia's status bar sorts each side by priority,
 * higher first; this maps the entries Theia and plugins contribute onto the WebStorm order:
 *
 *   [breadcrumbs] [other left entries] ...... [Ln:Col] [UTF-8] [LF] [Language] [plugins…] [🔔]
 *
 * Plugin and other entries keep their relative order but are clamped between the system band
 * and the notifications bell, so plugins end up right of the system entries (spec "Плагины VS Code").
 */

export type StatusBarSide = 'left' | 'right';

export interface StatusBarPlacement {
    readonly side: StatusBarSide;
    readonly priority: number;
}

export const BREADCRUMBS_STATUS_ID = 'forge-breadcrumbs';

/** Right-side system entries, left to right. */
export const RIGHT_SYSTEM_ENTRIES: readonly string[] = [
    'editor-status-cursor-position',
    'editor-status-encoding',
    'editor-status-eol',
    'editor-status-language',
    'editor-language-status-items'
];

/** Always the rightmost entry. */
export const NOTIFICATIONS_ENTRY = 'theia-notification-center';

/** Entries replaced by the Forge shell (the tool window stripes toggle the bottom panel). */
export const HIDDEN_ENTRIES: readonly string[] = ['bottom-panel-toggle'];

const LEFT_FIRST_PRIORITY = 1_000_000;
const LEFT_OTHERS_MAX = LEFT_FIRST_PRIORITY - 1;
const RIGHT_SYSTEM_TOP = 100_000;
const RIGHT_SYSTEM_STEP = 100;
const RIGHT_OTHERS_MAX = 50_000;
const RIGHT_OTHERS_MIN = -500_000;
const NOTIFICATIONS_PRIORITY = -1_000_000;

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/** Placement for an entry, or `undefined` if the Forge shell hides it. */
export function arrangeStatusBarEntry(id: string, side: StatusBarSide, priority: number | undefined): StatusBarPlacement | undefined {
    if (HIDDEN_ENTRIES.includes(id)) {
        return undefined;
    }
    if (id === BREADCRUMBS_STATUS_ID) {
        return { side: 'left', priority: LEFT_FIRST_PRIORITY };
    }
    const systemIndex = RIGHT_SYSTEM_ENTRIES.indexOf(id);
    if (systemIndex >= 0) {
        return { side: 'right', priority: RIGHT_SYSTEM_TOP - systemIndex * RIGHT_SYSTEM_STEP };
    }
    if (id === NOTIFICATIONS_ENTRY) {
        return { side: 'right', priority: NOTIFICATIONS_PRIORITY };
    }
    const value = priority ?? 0;
    return side === 'left'
        ? { side, priority: Math.min(value, LEFT_OTHERS_MAX) }
        : { side, priority: clamp(value, RIGHT_OTHERS_MIN, RIGHT_OTHERS_MAX) };
}
