/**
 * Pure model of tool window placement: which stripe zone each tool window button lives in and
 * in which order. No Theia imports here, so the logic is unit-tested in node and can move to
 * another shell if needed.
 *
 * WebStorm has two stripes (left and right window edge), each with a top and a bottom group:
 * - left top    → windows docked to the left side panel
 * - left bottom → windows docked to the bottom panel (shown from the left stripe)
 * - right top   → windows docked to the right side panel
 * - right bottom→ windows docked to the bottom panel (shown from the right stripe)
 */

export const STRIPE_ZONES = ['leftTop', 'leftBottom', 'rightTop', 'rightBottom'] as const;
export type StripeZone = typeof STRIPE_ZONES[number];

/** Shell area a zone docks into. Mirrors the side areas of Theia's ApplicationShell. */
export type DockArea = 'left' | 'right' | 'bottom';

export type ZoneLists = Record<StripeZone, string[]>;

export interface ToolWindowLayoutState {
    readonly version: 1;
    /** Explicit order per zone, written once the user moved something. Ids may be absent at runtime. */
    readonly zones: Readonly<Record<StripeZone, readonly string[]>>;
}

/** What the arrangement needs to know about one tool window. */
export interface ToolWindowPlacement {
    readonly id: string;
    readonly defaultZone: StripeZone;
    /** Default position inside the zone; smaller first. */
    readonly order: number;
}

export function isStripeZone(value: unknown): value is StripeZone {
    return typeof value === 'string' && (STRIPE_ZONES as readonly string[]).includes(value);
}

export function emptyZoneLists(): ZoneLists {
    return { leftTop: [], leftBottom: [], rightTop: [], rightBottom: [] };
}

export function createEmptyLayoutState(): ToolWindowLayoutState {
    return { version: 1, zones: emptyZoneLists() };
}

export function zoneToArea(zone: StripeZone): DockArea {
    switch (zone) {
        case 'leftTop': return 'left';
        case 'rightTop': return 'right';
        case 'leftBottom':
        case 'rightBottom': return 'bottom';
    }
}

/**
 * Zone for a window nobody declared (plugin views, other Theia views), from the area it asked for.
 * The spec puts plugin panels on the right; bottom panels (output, debug console) stay at the bottom.
 */
export function defaultZoneForArea(area: string): StripeZone | undefined {
    switch (area) {
        case 'left':
        case 'right': return 'rightTop';
        case 'bottom': return 'leftBottom';
        default: return undefined;
    }
}

/** Zone a window is stored in, if the user ever placed it explicitly. */
export function storedZoneOf(state: ToolWindowLayoutState, id: string): StripeZone | undefined {
    return STRIPE_ZONES.find(zone => state.zones[zone].includes(id));
}

/** Validates data read from storage; anything malformed falls back to an empty state. */
export function parseLayoutState(raw: unknown): ToolWindowLayoutState {
    if (typeof raw !== 'object' || raw === null) {
        return createEmptyLayoutState();
    }
    const candidate = raw as { version?: unknown; zones?: unknown };
    if (candidate.version !== 1 || typeof candidate.zones !== 'object' || candidate.zones === null) {
        return createEmptyLayoutState();
    }
    const rawZones = candidate.zones as Record<string, unknown>;
    const zones = emptyZoneLists();
    const seen = new Set<string>();
    for (const zone of STRIPE_ZONES) {
        const list = rawZones[zone];
        if (!Array.isArray(list)) {
            continue;
        }
        for (const id of list) {
            // An id may live in one zone only: the first occurrence wins.
            if (typeof id === 'string' && id.length > 0 && !seen.has(id)) {
                seen.add(id);
                zones[zone].push(id);
            }
        }
    }
    return { version: 1, zones };
}

/**
 * Buttons per zone for the windows available right now: explicitly placed ones in their stored
 * order first, then the rest in their default zone by `order` (ties keep input order).
 */
export function arrangeStripes(state: ToolWindowLayoutState, windows: readonly ToolWindowPlacement[]): ZoneLists {
    const result = emptyZoneLists();
    const available = new Map(windows.map(window => [window.id, window]));
    const placed = new Set<string>();
    for (const zone of STRIPE_ZONES) {
        for (const id of state.zones[zone]) {
            if (available.has(id) && !placed.has(id)) {
                result[zone].push(id);
                placed.add(id);
            }
        }
    }
    const rest = windows
        .map((window, index) => ({ window, index }))
        .filter(({ window }) => !placed.has(window.id))
        .sort((a, b) => a.window.order - b.window.order || a.index - b.index);
    for (const { window } of rest) {
        result[window.defaultZone].push(window.id);
        placed.add(window.id);
    }
    return result;
}

/**
 * Moves `id` to `toZone` at `toIndex`, where the index counts the buttons shown in that zone
 * without the moved one (what the user sees while dragging). `shown` is the current result of
 * {@link arrangeStripes}. The returned state stores the full order of every zone, so later
 * defaults do not reshuffle what the user arranged; stored ids that are not shown right now keep
 * their zone and go after the shown ones.
 */
export function moveToolWindow(state: ToolWindowLayoutState, shown: ZoneLists, id: string, toZone: StripeZone, toIndex: number): ToolWindowLayoutState {
    const shownIds = new Set(STRIPE_ZONES.flatMap(zone => shown[zone]));
    const zones = emptyZoneLists();
    for (const zone of STRIPE_ZONES) {
        const hidden = state.zones[zone].filter(stored => !shownIds.has(stored));
        zones[zone] = [...shown[zone], ...hidden].filter(entry => entry !== id);
    }
    const visibleCount = shown[toZone].filter(entry => entry !== id).length;
    const index = Math.max(0, Math.min(Math.floor(toIndex), visibleCount));
    zones[toZone].splice(index, 0, id);
    return { version: 1, zones };
}

/** Zone the window is in right now: stored placement, else its default. */
export function resolveZone(state: ToolWindowLayoutState, id: string, defaultZone: StripeZone): StripeZone {
    return storedZoneOf(state, id) ?? defaultZone;
}
