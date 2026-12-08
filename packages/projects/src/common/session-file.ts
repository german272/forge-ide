import { MAX_RECENT_PROJECTS } from './projects-protocol.js';
import { isProjectColor } from './project-colors.js';

/**
 * `~/.forge/session.json`: open project tabs in tab order, the active tab and the recent (closed)
 * projects. Written by the Electron main process (debounced 1 s, synchronously on quit).
 * Parsing never throws: garbage yields an empty session, invalid entries are dropped.
 */

export const SESSION_VERSION = 1;

export interface SessionTab {
    readonly id: string;
    readonly name: string;
    /** Absolute path; '' for a tab without a workspace (Theia's welcome page). */
    readonly root: string;
    /** `--forge-project-N`; '' when unknown (the registry picks one on restore). */
    readonly color: string;
    /** Epoch ms of the last activation (Ctrl+Tab order after a restart); 0 when unknown. */
    readonly lastActiveAt: number;
}

export interface SessionRecent {
    readonly id: string;
    readonly name: string;
    readonly root: string;
    readonly color: string;
    readonly lastActiveAt: number;
}

export interface SessionData {
    readonly version: number;
    readonly tabs: readonly SessionTab[];
    readonly activeId: string | undefined;
    /** Most recent first, at most MAX_RECENT_PROJECTS. */
    readonly recent: readonly SessionRecent[];
}

export const EMPTY_SESSION: SessionData = { version: SESSION_VERSION, tabs: [], activeId: undefined, recent: [] };

export function serializeSession(data: SessionData): string {
    const json = {
        version: SESSION_VERSION,
        tabs: data.tabs.map(tab => ({ id: tab.id, name: tab.name, root: tab.root, color: tab.color, lastActiveAt: tab.lastActiveAt })),
        activeId: data.activeId,
        recent: data.recent.map(entry => ({ id: entry.id, name: entry.name, root: entry.root, color: entry.color, lastActiveAt: entry.lastActiveAt }))
    };
    return JSON.stringify(json, undefined, 2) + '\n';
}

export function parseSession(text: string | undefined): SessionData {
    if (!text) {
        return EMPTY_SESSION;
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return EMPTY_SESSION;
    }
    if (!isRecord(raw)) {
        return EMPTY_SESSION;
    }
    const ids = new Set<string>();
    const tabRoots = new Set<string>();
    const tabs: SessionTab[] = [];
    for (const item of asArray(raw.tabs)) {
        const tab = parseEntry(item, true);
        if (tab && !ids.has(tab.id) && !tabRoots.has(tab.root)) {
            ids.add(tab.id);
            tabRoots.add(tab.root);
            tabs.push(tab);
        }
    }
    const recentRoots = new Set<string>();
    const recent: SessionRecent[] = [];
    for (const item of asArray(raw.recent)) {
        const entry = parseEntry(item, false);
        if (entry && !ids.has(entry.id) && !tabRoots.has(entry.root) && !recentRoots.has(entry.root) && recent.length < MAX_RECENT_PROJECTS) {
            ids.add(entry.id);
            recentRoots.add(entry.root);
            recent.push(entry);
        }
    }
    const requestedActive = typeof raw.activeId === 'string' ? raw.activeId : undefined;
    const activeId = tabs.some(tab => tab.id === requestedActive) ? requestedActive : tabs[0]?.id;
    return { version: SESSION_VERSION, tabs, activeId, recent };
}

function parseEntry(item: unknown, allowEmptyRoot: boolean): SessionTab | undefined {
    if (!isRecord(item)) {
        return undefined;
    }
    const { id, name, root, color, lastActiveAt } = item;
    if (typeof id !== 'string' || id.length === 0 || typeof root !== 'string') {
        return undefined;
    }
    if (root.length === 0 ? !allowEmptyRoot : !root.startsWith('/')) {
        return undefined;
    }
    return {
        id,
        root,
        name: typeof name === 'string' && name.length > 0 ? name : projectNameFromRoot(root),
        color: isProjectColor(color) ? color : '',
        lastActiveAt: typeof lastActiveAt === 'number' && Number.isFinite(lastActiveAt) && lastActiveAt >= 0 ? lastActiveAt : 0
    };
}

/** Folder name; a workspace file without its extension; 'Welcome' for a tab without a workspace. */
export function projectNameFromRoot(root: string): string {
    const trimmed = root.replace(/\/+$/, '');
    if (trimmed.length === 0) {
        return root.length === 0 ? 'Welcome' : '/';
    }
    const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
    return base.replace(/\.(theia-workspace|code-workspace)$/, '') || base;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): readonly unknown[] {
    return Array.isArray(value) ? value : [];
}
