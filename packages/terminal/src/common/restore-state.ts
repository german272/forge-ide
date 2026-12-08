/**
 * Serialization of the terminal model per project (spec "Восстановление"): names, cwd and splits come
 * back after an IDE restart; sessions that ran a long command (dev, watch) or a script come back grey
 * with "▶ Restart"; plain shells are respawned in their cwd. After a window reload (or when a hibernated
 * project's view is re-created) the backend still has the processes, so live ones are re-attached instead. Pure functions, no Theia imports.
 */
import { emptyModel, layoutSessionIds, type TerminalModel } from './terminal-model.js';
import type { ShellState } from './terminal-protocol.js';
import type { SessionKind, SplitNode, TerminalActivity, TerminalRestoreState, TerminalSession, TerminalTab } from './terminal-types.js';

export const RESTORE_STATE_VERSION = 1;

/** What the service stores per project. */
export interface PersistedTerminals {
    readonly state: TerminalRestoreState;
    /**
     * Instance id of the backend (ForgeTerminalServer.getInstanceId) that ran the saved processes. The same
     * id on load means the same backend (window reload, a project view re-created after hibernation), so
     * process ids are still meaningful. Otherwise the backend restarted and its ids may now belong to other
     * processes. Data saved before stage 4 has no id and is treated as from another backend.
     */
    readonly backendId?: string;
    readonly scriptOrder?: readonly string[];
    readonly pinnedScripts?: readonly string[];
}

/**
 * Process ids of the saved sessions that may still be alive: only when the state was saved by the
 * current backend instance (`currentBackendId` undefined = unknown → none).
 */
export function restorableProcessIds(persisted: PersistedTerminals, currentBackendId: string | undefined): number[] {
    if (currentBackendId === undefined || persisted.backendId !== currentBackendId) {
        return [];
    }
    return persisted.state.sessions.map(session => session.processId).filter((id): id is number => id !== undefined);
}

export interface SerializeOptions {
    readonly panelHeight?: number;
    /** Sessions that are not persisted (terminals adopted from plugins / tasks). */
    readonly exclude?: (sessionId: string) => boolean;
}

export function serializeModel(model: TerminalModel, options: SerializeOptions = {}): TerminalRestoreState {
    const exclude = options.exclude ?? (() => false);
    const tabs: TerminalTab[] = [];
    const sessions: TerminalSession[] = [];
    for (const tab of model.tabs) {
        const ids = layoutSessionIds(tab.layout);
        if (ids.some(exclude)) {
            continue;
        }
        tabs.push(tab);
        for (const id of ids) {
            const session = model.sessions[id];
            if (session) {
                sessions.push(session);
            }
        }
    }
    const activeTabId = tabs.some(tab => tab.id === model.activeTabId) ? model.activeTabId : undefined;
    return {
        version: RESTORE_STATE_VERSION,
        tabs,
        sessions,
        ...(activeTabId !== undefined ? { activeTabId } : {}),
        ...(options.panelHeight !== undefined ? { panelHeight: options.panelHeight } : {})
    };
}

export interface RestoredModel {
    readonly model: TerminalModel;
    /** Plain shells to respawn in their cwd (no process yet). */
    readonly respawn: readonly string[];
    readonly panelHeight?: number;
}

/**
 * Builds the model from a saved state. `alive` = live shells by process id (getStates after a window
 * reload); empty after an IDE restart, when every process is gone.
 */
export function restoreModel(state: TerminalRestoreState, alive: ReadonlyMap<number, ShellState> = new Map()): RestoredModel {
    const sessions: Record<string, TerminalSession> = {};
    const respawn: string[] = [];
    const byId = new Map(state.sessions.map(session => [session.id, session]));
    for (const tab of state.tabs) {
        for (const id of layoutSessionIds(tab.layout)) {
            const saved = byId.get(id);
            if (!saved) {
                continue;
            }
            const live = saved.processId !== undefined ? alive.get(saved.processId) : undefined;
            if (live && live.alive) {
                sessions[id] = reattached(saved, live);
            } else if (saved.needsRestart || saved.kind === 'script' || saved.activity === 'running') {
                sessions[id] = withoutUndefined({ ...saved, processId: undefined, activity: 'stopped', needsRestart: true, exitCode: undefined });
            } else {
                sessions[id] = withoutUndefined({ ...saved, processId: undefined, activity: 'idle', exitCode: undefined, commandStartedAt: undefined });
                respawn.push(id);
            }
        }
    }
    const tabs = state.tabs.map(tab => ({ ...tab, badge: false }));
    const model: TerminalModel = {
        ...emptyModel(),
        tabs,
        sessions,
        activeTabId: tabs.some(tab => tab.id === state.activeTabId) ? state.activeTabId : tabs[0]?.id,
        nextId: nextFreeId([...tabs.map(tab => tab.id), ...Object.keys(sessions)])
    };
    return { model, respawn, ...(state.panelHeight !== undefined ? { panelHeight: state.panelHeight } : {}) };
}

function reattached(saved: TerminalSession, live: ShellState): TerminalSession {
    let activity: TerminalActivity = saved.activity;
    let command = saved.command;
    if (live.runningCommand !== undefined) {
        activity = 'running';
        command = live.runningCommand || command;
    } else if (saved.activity === 'running' || saved.activity === 'stopped') {
        // The command finished while the window was reloading.
        activity = live.lastExitCode === undefined ? 'idle' : live.lastExitCode === 0 ? 'success' : 'error';
    }
    return withoutUndefined({ ...saved, activity, command, cwd: live.cwd ?? saved.cwd, needsRestart: undefined });
}

// ------------------------------------------------------------------------------------- validation

const ACTIVITIES: readonly TerminalActivity[] = ['idle', 'running', 'success', 'error', 'stopped'];
const KINDS: readonly SessionKind[] = ['shell', 'script'];

/** Validates data read from storage; drops broken tabs / sessions, returns undefined for unusable data. */
export function parsePersisted(raw: unknown): PersistedTerminals | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const state = parseRestoreState(raw.state);
    if (!state) {
        return undefined;
    }
    return {
        state,
        ...(typeof raw.backendId === 'string' && raw.backendId ? { backendId: raw.backendId } : {}),
        ...(isStringArray(raw.scriptOrder) ? { scriptOrder: raw.scriptOrder } : {}),
        ...(isStringArray(raw.pinnedScripts) ? { pinnedScripts: raw.pinnedScripts } : {})
    };
}

export function parseRestoreState(raw: unknown): TerminalRestoreState | undefined {
    if (!isRecord(raw) || raw.version !== RESTORE_STATE_VERSION || !Array.isArray(raw.tabs) || !Array.isArray(raw.sessions)) {
        return undefined;
    }
    const sessions = new Map<string, TerminalSession>();
    for (const candidate of raw.sessions) {
        const session = parseSession(candidate);
        if (session && !sessions.has(session.id)) {
            sessions.set(session.id, session);
        }
    }
    const used = new Set<string>();
    const tabIds = new Set<string>();
    const tabs: TerminalTab[] = [];
    for (const candidate of raw.tabs) {
        const tab = parseTab(candidate, sessions);
        if (!tab || tabIds.has(tab.id)) {
            continue;
        }
        const ids = layoutSessionIds(tab.layout);
        if (ids.some(id => used.has(id)) || new Set(ids).size !== ids.length) {
            continue;
        }
        ids.forEach(id => used.add(id));
        tabIds.add(tab.id);
        tabs.push(tab);
    }
    const activeTabId = typeof raw.activeTabId === 'string' && tabIds.has(raw.activeTabId) ? raw.activeTabId : undefined;
    const panelHeight = typeof raw.panelHeight === 'number' && Number.isFinite(raw.panelHeight) && raw.panelHeight > 0 ? raw.panelHeight : undefined;
    return {
        version: RESTORE_STATE_VERSION,
        tabs,
        sessions: [...sessions.values()].filter(session => used.has(session.id)),
        ...(activeTabId !== undefined ? { activeTabId } : {}),
        ...(panelHeight !== undefined ? { panelHeight } : {})
    };
}

function parseSession(raw: unknown): TerminalSession | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.cwd !== 'string' || !raw.cwd) {
        return undefined;
    }
    const kind = KINDS.find(value => value === raw.kind) ?? 'shell';
    const activity = ACTIVITIES.find(value => value === raw.activity) ?? 'idle';
    return withoutUndefined<TerminalSession>({
        id: raw.id,
        kind,
        activity,
        cwd: raw.cwd,
        processId: isInteger(raw.processId) ? raw.processId : undefined,
        profile: typeof raw.profile === 'string' ? raw.profile : undefined,
        command: typeof raw.command === 'string' ? raw.command : undefined,
        exitCode: isInteger(raw.exitCode) ? raw.exitCode : undefined,
        commandStartedAt: typeof raw.commandStartedAt === 'number' ? raw.commandStartedAt : undefined,
        scriptId: typeof raw.scriptId === 'string' ? raw.scriptId : undefined,
        needsRestart: raw.needsRestart === true ? true : undefined
    });
}

function parseTab(raw: unknown, sessions: ReadonlyMap<string, TerminalSession>): TerminalTab | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') {
        return undefined;
    }
    const layout = parseLayout(raw.layout, sessions);
    if (!layout) {
        return undefined;
    }
    const ids = layoutSessionIds(layout);
    const activeSessionId = typeof raw.activeSessionId === 'string' && ids.includes(raw.activeSessionId) ? raw.activeSessionId : ids[0];
    return {
        id: raw.id,
        name: raw.name,
        nameLocked: raw.nameLocked === true,
        layout,
        activeSessionId,
        badge: raw.badge === true
    };
}

/** Keeps the valid part of a layout: unknown sessions are dropped, single-child splits collapse. */
function parseLayout(raw: unknown, sessions: ReadonlyMap<string, TerminalSession>, depth = 0): SplitNode | undefined {
    if (!isRecord(raw) || depth > 16) {
        return undefined;
    }
    if (raw.kind === 'leaf') {
        return typeof raw.sessionId === 'string' && sessions.has(raw.sessionId) ? { kind: 'leaf', sessionId: raw.sessionId } : undefined;
    }
    if (raw.kind !== 'split' || (raw.orientation !== 'horizontal' && raw.orientation !== 'vertical') || !Array.isArray(raw.children)) {
        return undefined;
    }
    const children = raw.children.map(child => parseLayout(child, sessions, depth + 1)).filter((child): child is SplitNode => !!child);
    if (children.length === 0) {
        return undefined;
    }
    if (children.length === 1) {
        return children[0];
    }
    const sizesValid = Array.isArray(raw.sizes) && raw.sizes.length === children.length && raw.children.length === children.length
        && raw.sizes.every(size => typeof size === 'number' && Number.isFinite(size) && size > 0);
    return {
        kind: 'split',
        orientation: raw.orientation,
        children,
        ...(sizesValid ? { sizes: (raw.sizes as number[]).slice() } : {})
    };
}

// ------------------------------------------------------------------------------------- helpers

function nextFreeId(ids: readonly string[]): number {
    let max = 0;
    for (const id of ids) {
        const match = /^[a-z]+(\d+)$/.exec(id);
        if (match) {
            max = Math.max(max, Number(match[1]));
        }
    }
    return max + 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
}

function withoutUndefined<T extends object>(value: T): T {
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
        if (field !== undefined) {
            result[key] = field;
        }
    }
    return result as T;
}
