/**
 * The live model of Forge terminals as a pure, immutable reducer (no Theia imports). The frontend
 * service keeps the current {@link TerminalModel} and replaces it with the result of these functions;
 * the strip and the panel render it. Every function returns a new model and never mutates its input.
 */
import { autoTabName, shellDisplayName } from './auto-name.js';
import type { ProjectScript, ShellEvent } from './terminal-protocol.js';
import type { SplitNode, SplitOrientation, TerminalActivity, TerminalSession, TerminalTab } from './terminal-types.js';

export interface TerminalModel {
    /** Strip order. */
    readonly tabs: readonly TerminalTab[];
    readonly sessions: Readonly<Record<string, TerminalSession>>;
    readonly activeTabId: string | undefined;
    /** Shell executable per session (for auto names when no command runs). */
    readonly shells: Readonly<Record<string, string>>;
    /** Counter for `t<n>` / `s<n>` ids. */
    readonly nextId: number;
}

/** A command that ran shorter than this gives the tab its shell name back when it ends (`ls`, `git status`, `false`). */
export const AUTO_NAME_KEEP_MS = 1_000;
/** Exit code of a command stopped with Ctrl+C: the user stopped it, so it is neither ✓ nor ✕. */
export const SIGINT_EXIT_CODE = 130;

export function emptyModel(): TerminalModel {
    return { tabs: [], sessions: {}, activeTabId: undefined, shells: {}, nextId: 1 };
}

/** Fields of a new session; the id is assigned by the model. */
export interface NewSession {
    readonly kind?: TerminalSession['kind'];
    readonly cwd: string;
    readonly processId?: number;
    readonly profile?: string;
    readonly scriptId?: string;
    readonly command?: string;
    readonly activity?: TerminalActivity;
    /** Shell executable, for the auto name. */
    readonly shell?: string;
}

export interface NewTab extends NewSession {
    /** Fixed name (script tabs, adopted terminals). Without it the tab is auto-named. */
    readonly name?: string;
    readonly nameLocked?: boolean;
    /** Make it the active tab (default true; a model without an active tab always takes it). */
    readonly activate?: boolean;
}

export interface ModelChange<T> {
    readonly model: TerminalModel;
    readonly value: T;
}

// ------------------------------------------------------------------------------------- queries

export function getTab(model: TerminalModel, tabId: string | undefined): TerminalTab | undefined {
    return tabId === undefined ? undefined : model.tabs.find(tab => tab.id === tabId);
}

export function getSession(model: TerminalModel, sessionId: string | undefined): TerminalSession | undefined {
    return sessionId === undefined ? undefined : model.sessions[sessionId];
}

/** Session ids of a layout in reading order (left to right, top to bottom). */
export function layoutSessionIds(node: SplitNode): string[] {
    return node.kind === 'leaf' ? [node.sessionId] : node.children.flatMap(layoutSessionIds);
}

export function tabSessions(model: TerminalModel, tab: TerminalTab): TerminalSession[] {
    return layoutSessionIds(tab.layout).map(id => model.sessions[id]).filter((session): session is TerminalSession => !!session);
}

export function tabOfSession(model: TerminalModel, sessionId: string): TerminalTab | undefined {
    return model.tabs.find(tab => layoutSessionIds(tab.layout).includes(sessionId));
}

export function sessionByProcess(model: TerminalModel, processId: number): TerminalSession | undefined {
    return Object.values(model.sessions).find(session => session.processId === processId);
}

export function scriptTab(model: TerminalModel, scriptId: string): TerminalTab | undefined {
    return model.tabs.find(tab => tabSessions(model, tab).some(session => session.scriptId === scriptId));
}

const ACTIVITY_PRIORITY: Readonly<Record<TerminalActivity, number>> = { error: 4, running: 3, success: 2, idle: 1, stopped: 0 };

/** The most important of several indicators: error > running > success > idle > stopped. */
export function aggregateActivity(activities: readonly TerminalActivity[]): TerminalActivity {
    let result: TerminalActivity = 'stopped';
    for (const activity of activities) {
        if (ACTIVITY_PRIORITY[activity] > ACTIVITY_PRIORITY[result]) {
            result = activity;
        }
    }
    return result;
}

export function tabActivity(model: TerminalModel, tabId: string): TerminalActivity {
    const tab = getTab(model, tabId);
    return tab ? aggregateActivity(tabSessions(model, tab).map(session => session.activity)) : 'stopped';
}

/** The tab `step` positions away from the active one, cyclically (`1` = next, `-1` = previous). */
export function neighbourTabId(model: TerminalModel, step: number): string | undefined {
    const count = model.tabs.length;
    if (count === 0) {
        return undefined;
    }
    const index = model.tabs.findIndex(tab => tab.id === model.activeTabId);
    if (index < 0) {
        return model.tabs[0].id;
    }
    return model.tabs[(((index + step) % count) + count) % count].id;
}

/** A command runs in some session (stage 4: a busy project is not hibernated automatically). */
export function hasRunningCommand(model: TerminalModel): boolean {
    return Object.values(model.sessions).some(session => session.activity === 'running');
}

/** Sessions of a stopped restored set: grey with "▶ Restart". */
export function sessionsNeedingRestart(model: TerminalModel): TerminalSession[] {
    return model.tabs.flatMap(tab => tabSessions(model, tab)).filter(session => session.needsRestart);
}

// ------------------------------------------------------------------------------------- tabs

/** Adds a tab with one session at the end of the strip. */
export function addTab(model: TerminalModel, init: NewTab): ModelChange<{ readonly tab: TerminalTab; readonly session: TerminalSession }> {
    const tabId = `t${model.nextId}`;
    const sessionId = `s${model.nextId + 1}`;
    const session = newSession(sessionId, init);
    const shells = init.shell ? { ...model.shells, [sessionId]: init.shell } : model.shells;
    const tab: TerminalTab = {
        id: tabId,
        name: init.name ?? autoTabName(init.command, init.shell),
        nameLocked: init.nameLocked ?? init.name !== undefined,
        layout: { kind: 'leaf', sessionId },
        activeSessionId: sessionId,
        badge: false
    };
    const activate = init.activate !== false || model.activeTabId === undefined;
    return {
        model: {
            tabs: [...model.tabs, tab],
            sessions: { ...model.sessions, [sessionId]: session },
            activeTabId: activate ? tabId : model.activeTabId,
            shells,
            nextId: model.nextId + 2
        },
        value: { tab, session }
    };
}

/** Removes a tab and its sessions; the active tab moves to the right neighbour (or the left one). */
export function closeTab(model: TerminalModel, tabId: string): ModelChange<readonly string[]> {
    const index = model.tabs.findIndex(tab => tab.id === tabId);
    if (index < 0) {
        return { model, value: [] };
    }
    const removed = layoutSessionIds(model.tabs[index].layout);
    const tabs = model.tabs.filter(tab => tab.id !== tabId);
    let activeTabId = model.activeTabId;
    if (activeTabId === tabId) {
        activeTabId = (tabs[index] ?? tabs[index - 1])?.id;
    }
    return { model: { ...model, tabs, sessions: omit(model.sessions, removed), shells: omit(model.shells, removed), activeTabId }, value: removed };
}

export function setActiveTab(model: TerminalModel, tabId: string): TerminalModel {
    if (model.activeTabId === tabId || !getTab(model, tabId)) {
        return model;
    }
    return { ...model, activeTabId: tabId };
}

/** Pins a name; an empty name unpins it and goes back to the auto name. */
export function renameTab(model: TerminalModel, tabId: string, name: string): TerminalModel {
    const trimmed = name.trim();
    return updateTab(model, tabId, tab => {
        if (trimmed) {
            return { ...tab, name: trimmed, nameLocked: true };
        }
        const session = model.sessions[tab.activeSessionId];
        const running = session?.activity === 'running' ? session.command : undefined;
        return { ...tab, name: autoTabName(running, model.shells[tab.activeSessionId]), nameLocked: false };
    });
}

export function setBadge(model: TerminalModel, tabId: string, badge: boolean): TerminalModel {
    return updateTab(model, tabId, tab => tab.badge === badge ? tab : { ...tab, badge });
}

/** Moves a tab to a new index in the strip. */
export function moveTab(model: TerminalModel, tabId: string, toIndex: number): TerminalModel {
    const from = model.tabs.findIndex(tab => tab.id === tabId);
    if (from < 0) {
        return model;
    }
    const tabs = [...model.tabs];
    const [tab] = tabs.splice(from, 1);
    tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, tab);
    return { ...model, tabs };
}

// ------------------------------------------------------------------------------------- sessions

/** Splits the session's pane: the new session goes right (`horizontal`) or below (`vertical`) of it. */
export function splitSession(model: TerminalModel, sessionId: string, orientation: SplitOrientation, init: NewSession): ModelChange<TerminalSession | undefined> {
    const tab = tabOfSession(model, sessionId);
    if (!tab) {
        return { model, value: undefined };
    }
    const newId = `s${model.nextId}`;
    const session = newSession(newId, init);
    const layout = insertSplit(tab.layout, sessionId, orientation, newId);
    const next: TerminalModel = {
        ...model,
        tabs: model.tabs.map(candidate => candidate.id === tab.id ? { ...candidate, layout, activeSessionId: newId } : candidate),
        sessions: { ...model.sessions, [newId]: session },
        shells: init.shell ? { ...model.shells, [newId]: init.shell } : model.shells,
        nextId: model.nextId + 1
    };
    return { model: next, value: session };
}

/** Removes one pane. The last pane of a tab closes the tab (`closedTabId`). */
export function removeSession(model: TerminalModel, sessionId: string): ModelChange<{ readonly closedTabId?: string }> {
    const tab = tabOfSession(model, sessionId);
    if (!tab) {
        return { model: { ...model, sessions: omit(model.sessions, [sessionId]), shells: omit(model.shells, [sessionId]) }, value: {} };
    }
    const layout = removeLeaf(tab.layout, sessionId);
    if (!layout) {
        return { model: closeTab(model, tab.id).model, value: { closedTabId: tab.id } };
    }
    const remaining = layoutSessionIds(layout);
    const activeSessionId = remaining.includes(tab.activeSessionId) ? tab.activeSessionId : remaining[0];
    return {
        model: {
            ...model,
            tabs: model.tabs.map(candidate => candidate.id === tab.id ? { ...candidate, layout, activeSessionId } : candidate),
            sessions: omit(model.sessions, [sessionId]),
            shells: omit(model.shells, [sessionId])
        },
        value: {}
    };
}

export function setActiveSession(model: TerminalModel, sessionId: string): TerminalModel {
    const tab = tabOfSession(model, sessionId);
    if (!tab || tab.activeSessionId === sessionId) {
        return model;
    }
    return updateTab(model, tab.id, candidate => ({ ...candidate, activeSessionId: sessionId }));
}

export function updateSession(model: TerminalModel, sessionId: string, patch: Partial<Omit<TerminalSession, 'id'>>): TerminalModel {
    const session = model.sessions[sessionId];
    if (!session) {
        return model;
    }
    return { ...model, sessions: { ...model.sessions, [sessionId]: { ...session, ...patch } } };
}

/** A session got a (new) process: a fresh shell, a restart or a respawn after an IDE restart. */
export function attachProcess(model: TerminalModel, sessionId: string, processId: number, shell?: string): TerminalModel {
    const updated = updateSession(model, sessionId, {
        processId,
        activity: 'idle',
        exitCode: undefined,
        needsRestart: undefined
    });
    if (!shell) {
        return updated;
    }
    const withShell: TerminalModel = { ...updated, shells: { ...updated.shells, [sessionId]: shell } };
    const tab = tabOfSession(withShell, sessionId);
    if (tab && !tab.nameLocked && tab.activeSessionId === sessionId) {
        return updateTab(withShell, tab.id, candidate => ({ ...candidate, name: shellDisplayName(shell) }));
    }
    return withShell;
}

/** Sizes after the user dragged a split handle; `path` = child indices from the tab's root split. */
export function setSplitSizes(model: TerminalModel, tabId: string, path: readonly number[], sizes: readonly number[]): TerminalModel {
    return updateTab(model, tabId, tab => ({ ...tab, layout: setSizesAt(tab.layout, path, sizes) }));
}

// ------------------------------------------------------------------------------------- shell events

export interface ShellEventContext {
    /** Tab shown in the visible panel (undefined while the panel is hidden): it gets no badge. */
    readonly visibleTabId: string | undefined;
}

export interface FinishedCommand {
    readonly sessionId: string;
    readonly tabId: string;
    readonly command: string | undefined;
    readonly exitCode: number | undefined;
    readonly durationMs: number;
    /** The finish put a badge on the tab (the user did not see it). */
    readonly badged: boolean;
}

/**
 * Applies a shell integration event to the session running that process. Indicator rules (WebStorm-like):
 * commandStarted → running; commandFinished → ✓ / ✕ by the exit code, which stays until the next command
 * starts; a prompt without a finished command (no shell integration for it, Ctrl+C) → idle; exit → stopped.
 */
export function applyShellEvent(model: TerminalModel, event: ShellEvent, context: ShellEventContext): ModelChange<FinishedCommand | undefined> {
    const session = sessionByProcess(model, event.processId);
    if (!session) {
        return { model, value: undefined };
    }
    switch (event.kind) {
        case 'commandStarted': {
            let next = updateSession(model, session.id, {
                activity: 'running',
                command: event.command || session.command,
                commandStartedAt: event.time,
                exitCode: undefined
            });
            next = autoRename(next, session.id, event.command || undefined);
            return { model: next, value: undefined };
        }
        case 'commandFinished':
            return finishCommand(model, session, event.exitCode, event.time, context, 'idle');
        case 'prompt': {
            if (session.activity === 'running' || session.activity === 'stopped') {
                return { model: updateSession(model, session.id, { activity: 'idle' }), value: undefined };
            }
            return { model, value: undefined };
        }
        case 'cwd':
            return { model: session.cwd === event.cwd ? model : updateSession(model, session.id, { cwd: event.cwd }), value: undefined };
        case 'exit': {
            if (session.activity === 'running') {
                const finished = finishCommand(model, session, event.exitCode, event.time, context, 'stopped');
                return { model: updateSession(finished.model, session.id, { activity: 'stopped', processId: undefined }), value: finished.value };
            }
            return { model: updateSession(model, session.id, { activity: 'stopped', processId: undefined, exitCode: event.exitCode }), value: undefined };
        }
    }
}

function finishCommand(model: TerminalModel, session: TerminalSession, exitCode: number | undefined, time: number,
    context: ShellEventContext, unknownActivity: TerminalActivity): ModelChange<FinishedCommand | undefined> {
    const tab = tabOfSession(model, session.id);
    if (!tab) {
        return { model, value: undefined };
    }
    const wasRunning = session.activity === 'running';
    const activity: TerminalActivity = exitCode === undefined || exitCode === SIGINT_EXIT_CODE ? unknownActivity : exitCode === 0 ? 'success' : 'error';
    let next = updateSession(model, session.id, { activity, exitCode });
    if (!wasRunning) {
        // A stray "finished" (e.g. Ctrl+C at an empty prompt): only the indicator changes.
        return { model: next, value: undefined };
    }
    const durationMs = session.commandStartedAt !== undefined ? Math.max(0, time - session.commandStartedAt) : 0;
    const badged = context.visibleTabId !== tab.id && exitCode !== SIGINT_EXIT_CODE;
    if (badged) {
        next = setBadge(next, tab.id, true);
    }
    if (durationMs < AUTO_NAME_KEEP_MS) {
        // Quick commands do not leave their name on the tab; long ones (dev, test) keep it next to ✓ / ✕.
        next = autoRename(next, session.id, undefined);
    }
    return { model: next, value: { sessionId: session.id, tabId: tab.id, command: session.command, exitCode, durationMs, badged } };
}

function autoRename(model: TerminalModel, sessionId: string, command: string | undefined): TerminalModel {
    const tab = tabOfSession(model, sessionId);
    if (!tab || tab.nameLocked || tab.activeSessionId !== sessionId) {
        return model;
    }
    const name = autoTabName(command, model.shells[sessionId]);
    return tab.name === name ? model : updateTab(model, tab.id, candidate => ({ ...candidate, name }));
}

// ------------------------------------------------------------------------------------- scripts

/** Script buttons in the user's order: pinned first (in pinned order), then the saved order, then the rest as discovered. */
export function orderScripts(scripts: readonly ProjectScript[], order: readonly string[], pinned: readonly string[]): ProjectScript[] {
    const rank = (script: ProjectScript): [number, number] => {
        const pin = pinned.indexOf(script.id);
        if (pin >= 0) {
            return [0, pin];
        }
        const position = order.indexOf(script.id);
        return position >= 0 ? [1, position] : [2, scripts.indexOf(script)];
    };
    return [...scripts].sort((a, b) => {
        const [groupA, indexA] = rank(a);
        const [groupB, indexB] = rank(b);
        return groupA - groupB || indexA - indexB;
    });
}

// ------------------------------------------------------------------------------------- layout helpers

export function insertSplit(node: SplitNode, target: string, orientation: SplitOrientation, newId: string): SplitNode {
    const leaf: SplitNode = { kind: 'leaf', sessionId: newId };
    if (node.kind === 'leaf') {
        return node.sessionId === target ? { kind: 'split', orientation, children: [node, leaf] } : node;
    }
    const index = node.children.findIndex(child => child.kind === 'leaf' && child.sessionId === target);
    if (index >= 0 && node.orientation === orientation) {
        const children = [...node.children.slice(0, index + 1), leaf, ...node.children.slice(index + 1)];
        let sizes: number[] | undefined;
        if (node.sizes && node.sizes.length === node.children.length) {
            const half = node.sizes[index] / 2;
            sizes = [...node.sizes.slice(0, index), half, half, ...node.sizes.slice(index + 1)];
        }
        return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map(child => insertSplit(child, target, orientation, newId)) };
}

export function removeLeaf(node: SplitNode, target: string): SplitNode | undefined {
    if (node.kind === 'leaf') {
        return node.sessionId === target ? undefined : node;
    }
    const kept: SplitNode[] = [];
    const keptSizes: number[] = [];
    node.children.forEach((child, index) => {
        const result = removeLeaf(child, target);
        if (result) {
            kept.push(result);
            keptSizes.push(node.sizes?.[index] ?? 1);
        }
    });
    if (kept.length === 0) {
        return undefined;
    }
    if (kept.length === 1) {
        return kept[0];
    }
    const total = keptSizes.reduce((sum, size) => sum + size, 0);
    const sizes = node.sizes && kept.length !== node.children.length ? keptSizes.map(size => size / total) : node.sizes;
    return { ...node, children: kept, sizes };
}

function setSizesAt(node: SplitNode, path: readonly number[], sizes: readonly number[]): SplitNode {
    if (node.kind === 'leaf') {
        return node;
    }
    if (path.length === 0) {
        return sizes.length === node.children.length ? { ...node, sizes: [...sizes] } : node;
    }
    const [head, ...rest] = path;
    if (head < 0 || head >= node.children.length) {
        return node;
    }
    return { ...node, children: node.children.map((child, index) => index === head ? setSizesAt(child, rest, sizes) : child) };
}

// ------------------------------------------------------------------------------------- internals

function newSession(id: string, init: NewSession): TerminalSession {
    const session: TerminalSession = {
        id,
        kind: init.kind ?? (init.scriptId ? 'script' : 'shell'),
        processId: init.processId,
        activity: init.activity ?? (init.processId === undefined ? 'stopped' : 'idle'),
        cwd: init.cwd,
        profile: init.profile,
        command: init.command,
        scriptId: init.scriptId
    };
    return dropUndefined(session);
}

function updateTab(model: TerminalModel, tabId: string, update: (tab: TerminalTab) => TerminalTab): TerminalModel {
    let changed = false;
    const tabs = model.tabs.map(tab => {
        if (tab.id !== tabId) {
            return tab;
        }
        const next = update(tab);
        changed = changed || next !== tab;
        return next;
    });
    return changed ? { ...model, tabs } : model;
}

function omit<T>(record: Readonly<Record<string, T>>, keys: readonly string[]): Record<string, T> {
    const result: Record<string, T> = {};
    for (const [key, value] of Object.entries(record)) {
        if (!keys.includes(key)) {
            result[key] = value;
        }
    }
    return result;
}

function dropUndefined<T extends object>(value: T): T {
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
        if (field !== undefined) {
            result[key] = field;
        }
    }
    return result as T;
}

