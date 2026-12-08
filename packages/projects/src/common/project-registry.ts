import {
    DEFAULT_PROJECTS_SETTINGS, MAX_RECENT_PROJECTS, ProjectFlagsUpdate, ProjectInfo, ProjectState, ProjectsSettings, ProjectsSnapshot, RecentProject
} from './projects-protocol.js';
import { isProjectColor, pickProjectColor } from './project-colors.js';
import { projectNameFromRoot, SESSION_VERSION, SessionData } from './session-file.js';

/**
 * Policy of the multi-project window, without Electron: open tabs and their states, recent projects,
 * activation, Ctrl+Tab, warm limit (LRU) and hibernation by timer. Every operation mutates the
 * registry and returns the view effects the Electron adapter applies (docs/stage4-design.md).
 *
 * A project has a view (a Theia frontend in a WebContentsView) exactly when it is active or warm.
 */

/** Presses of Ctrl+Tab closer than this walk further along the MRU snapshot of the first press. */
export const CYCLE_COMMIT_MS = 1000;

export interface ProjectRecord {
    readonly id: string;
    name: string;
    root: string;
    color: string;
    state: ProjectState;
    /** Epoch ms of the last activation. */
    lastActiveAt: number;
    /** Epoch ms the project became warm (0 unless warm). */
    warmSince: number;
    failed: boolean;
    busy: boolean;
    dirtyEditors: boolean;
    dirtyGit: boolean;
}

/**
 * What the adapter must do after an operation. Order: `destroy`, `create`, `show`, `hide`.
 * - `create`: projects that need a new view (woken or opened); `show` may be one of them.
 * - `show`: the new active project (show + focus its view, re-apply its menu).
 * - `hide`: projects that became warm (view hidden, throttled).
 * - `destroy`: projects whose view must go (hibernated or closed); a project is never both in
 *   `destroy` and `hide`.
 * - `changed`: the snapshot changed (broadcast to the views, write the session).
 */
export interface RegistryEffects {
    readonly show?: string;
    readonly hide: readonly string[];
    readonly create: readonly string[];
    readonly destroy: readonly string[];
    readonly changed: boolean;
}

export const NO_EFFECTS: RegistryEffects = { hide: [], create: [], destroy: [], changed: false };

export interface OpenResult {
    readonly id: string;
    readonly effects: RegistryEffects;
}

export interface RegistryOpenOptions {
    /** Default: the folder name (see projectNameFromRoot). */
    readonly name?: string;
    /** Default true. A project opened without activation is a hibernated tab. */
    readonly activate?: boolean;
}

class EffectsBuilder {
    show: string | undefined;
    readonly hide = new Set<string>();
    readonly create = new Set<string>();
    readonly destroy = new Set<string>();
    changed = false;

    addHide(id: string): void {
        this.hide.add(id);
        this.changed = true;
    }

    addCreate(id: string): void {
        this.create.add(id);
        this.changed = true;
    }

    addDestroy(id: string): void {
        this.hide.delete(id);
        this.changed = true;
        if (this.create.delete(id)) {
            // Created and dropped within one operation: the view never existed.
            return;
        }
        this.destroy.add(id);
    }

    build(): RegistryEffects {
        if (!this.changed && this.show === undefined) {
            return NO_EFFECTS;
        }
        return {
            ...(this.show !== undefined ? { show: this.show } : {}),
            hide: [...this.hide],
            create: [...this.create],
            destroy: [...this.destroy],
            changed: this.changed
        };
    }
}

interface CycleState {
    /** MRU order at the first press. */
    order: string[];
    index: number;
    lastPressAt: number;
    /** Active project at the first press. */
    origin: string | undefined;
    /** lastActiveAt of projects the walk passed through, restored when the walk moves on. */
    readonly restore: Map<string, number>;
}

/** Strips trailing slashes (not of '/' itself). */
export function normalizeRoot(root: string): string {
    return root.length > 1 ? root.replace(/\/+$/, '') || '/' : root;
}

export class ProjectRegistry {

    protected readonly tabs: ProjectRecord[] = [];
    protected recentList: RecentProject[] = [];
    protected activeProjectId: string | undefined;
    protected currentSettings: ProjectsSettings;
    protected cycleState: CycleState | undefined;

    constructor(protected readonly newId: () => string, settings: ProjectsSettings = DEFAULT_PROJECTS_SETTINGS) {
        this.currentSettings = sanitizeSettings(settings);
    }

    get projects(): readonly Readonly<ProjectRecord>[] {
        return this.tabs;
    }

    get recent(): readonly RecentProject[] {
        return this.recentList;
    }

    get activeId(): string | undefined {
        return this.activeProjectId;
    }

    get active(): Readonly<ProjectRecord> | undefined {
        return this.activeProjectId === undefined ? undefined : this.get(this.activeProjectId);
    }

    get settings(): ProjectsSettings {
        return this.currentSettings;
    }

    get(id: string): Readonly<ProjectRecord> | undefined {
        return this.tabs.find(project => project.id === id);
    }

    findByRoot(root: string): Readonly<ProjectRecord> | undefined {
        const normalized = normalizeRoot(root);
        return this.tabs.find(project => project.root === normalized);
    }

    /** Whether the project currently has a view (active or warm). */
    hasView(id: string): boolean {
        const project = this.get(id);
        return project !== undefined && project.state !== 'hibernated';
    }

    /** Open projects, most recently active first (active first, ties in tab order). */
    mruOrder(): string[] {
        return this.tabs
            .map((project, index) => ({ project, index }))
            .sort((a, b) => {
                const activeA = a.project.id === this.activeProjectId ? 1 : 0;
                const activeB = b.project.id === this.activeProjectId ? 1 : 0;
                return (activeB - activeA) || (b.project.lastActiveAt - a.project.lastActiveAt) || (a.index - b.index);
            })
            .map(entry => entry.project.id);
    }

    /**
     * Replaces the registry with a stored session: the active tab gets a view, all others are
     * hibernated ("active at once, the rest lazily"). With `activate: false` every tab is hibernated
     * and nothing is active (the caller opens another project right away, e.g. `forge <path>`).
     */
    restore(session: SessionData, now: number, options: { readonly activate?: boolean } = {}): RegistryEffects {
        this.tabs.length = 0;
        this.activeProjectId = undefined;
        this.cycleState = undefined;
        this.recentList = session.recent.slice(0, MAX_RECENT_PROJECTS).map(entry => ({ ...entry }));
        for (const tab of session.tabs) {
            const root = normalizeRoot(tab.root);
            if (this.tabs.some(project => project.id === tab.id || project.root === root)) {
                continue;
            }
            this.tabs.push({
                id: tab.id,
                name: tab.name || projectNameFromRoot(root),
                root,
                color: isProjectColor(tab.color) ? tab.color : '',
                state: 'hibernated',
                lastActiveAt: tab.lastActiveAt,
                warmSince: 0,
                failed: false,
                busy: false,
                dirtyEditors: false,
                dirtyGit: false
            });
            this.recentList = this.recentList.filter(entry => entry.root !== root && entry.id !== tab.id);
        }
        for (const project of this.tabs) {
            if (!project.color) {
                project.color = this.pickColor();
            }
        }
        const effects = new EffectsBuilder();
        effects.changed = true;
        const active = options.activate === false ? undefined : this.tabs.find(project => project.id === session.activeId) ?? this.tabs[0];
        if (active) {
            this.doActivate(active.id, now, effects);
        }
        return effects.build();
    }

    /**
     * Opens a folder as a tab. A root that is already open is activated instead (no duplicates);
     * a root from Recent keeps its id (state.json) and colour.
     */
    open(root: string, now: number, options: RegistryOpenOptions = {}): OpenResult {
        const normalized = normalizeRoot(root);
        const activate = options.activate !== false;
        const existing = this.findByRoot(normalized);
        if (existing) {
            return { id: existing.id, effects: activate ? this.activate(existing.id, now) : NO_EFFECTS };
        }
        const fromRecent = normalized.length > 0 ? this.recentList.find(entry => entry.root === normalized) : undefined;
        if (fromRecent) {
            this.recentList = this.recentList.filter(entry => entry !== fromRecent);
        }
        const project: ProjectRecord = {
            id: fromRecent?.id ?? this.newId(),
            name: options.name ?? fromRecent?.name ?? projectNameFromRoot(normalized),
            root: normalized,
            color: fromRecent?.color && isProjectColor(fromRecent.color) ? fromRecent.color : this.pickColor(),
            state: 'hibernated',
            lastActiveAt: fromRecent?.lastActiveAt ?? 0,
            warmSince: 0,
            failed: false,
            busy: false,
            dirtyEditors: false,
            dirtyGit: false
        };
        this.tabs.push(project);
        const effects = new EffectsBuilder();
        effects.changed = true;
        if (activate) {
            this.cycleState = undefined;
            this.doActivate(project.id, now, effects);
        }
        return { id: project.id, effects: effects.build() };
    }

    activate(id: string, now: number): RegistryEffects {
        this.cycleState = undefined;
        const effects = new EffectsBuilder();
        this.doActivate(id, now, effects);
        return effects.build();
    }

    /** Closes a tab: its view goes, the project moves to Recent; the most recent other tab becomes active. */
    close(id: string, now: number): RegistryEffects {
        const index = this.tabs.findIndex(project => project.id === id);
        if (index < 0) {
            return NO_EFFECTS;
        }
        const effects = new EffectsBuilder();
        const [project] = this.tabs.splice(index, 1);
        effects.changed = true;
        this.cycleState = undefined;
        if (project.state !== 'hibernated') {
            effects.addDestroy(project.id);
        }
        if (project.root.length > 0) {
            this.addRecent({
                id: project.id,
                name: project.name,
                root: project.root,
                color: project.color,
                lastActiveAt: project.state === 'active' ? now : project.lastActiveAt
            });
        }
        if (this.activeProjectId === id) {
            this.activeProjectId = undefined;
            const next = this.mruOrder()[0];
            if (next !== undefined) {
                this.doActivate(next, now, effects);
            }
        }
        return effects.build();
    }

    /** Drag-and-drop: moves the tab to `toIndex` (0-based, clamped). */
    move(id: string, toIndex: number): RegistryEffects {
        const from = this.tabs.findIndex(project => project.id === id);
        if (from < 0) {
            return NO_EFFECTS;
        }
        const to = Math.max(0, Math.min(this.tabs.length - 1, Math.trunc(toIndex)));
        if (to === from) {
            return NO_EFFECTS;
        }
        const [project] = this.tabs.splice(from, 1);
        this.tabs.splice(to, 0, project);
        return { ...NO_EFFECTS, changed: true };
    }

    setFlags(id: string, flags: ProjectFlagsUpdate): RegistryEffects {
        const project = this.tabs.find(candidate => candidate.id === id);
        if (!project) {
            return NO_EFFECTS;
        }
        const effects = new EffectsBuilder();
        let released = false;
        if (flags.busy !== undefined && flags.busy !== project.busy) {
            project.busy = flags.busy;
            released ||= !flags.busy;
            effects.changed = true;
        }
        if (flags.dirtyEditors !== undefined && flags.dirtyEditors !== project.dirtyEditors) {
            // Not part of the snapshot: no broadcast needed.
            project.dirtyEditors = flags.dirtyEditors;
            released ||= !flags.dirtyEditors;
        }
        if (flags.dirtyGit !== undefined && flags.dirtyGit !== project.dirtyGit) {
            project.dirtyGit = flags.dirtyGit;
            effects.changed = true;
        }
        if (released) {
            this.enforceWarmLimit(effects);
        }
        return effects.build();
    }

    /** A terminal command failed in the project with this root: red dot unless it is the active one. */
    markFailed(root: string): RegistryEffects {
        const project = this.tabs.find(candidate => candidate.root === normalizeRoot(root));
        if (!project || project.id === this.activeProjectId || project.failed || project.root.length === 0) {
            return NO_EFFECTS;
        }
        project.failed = true;
        return { ...NO_EFFECTS, changed: true };
    }

    /**
     * Ctrl+Tab (1) / Ctrl+Shift+Tab (-1) in most-recently-used order. Presses within CYCLE_COMMIT_MS
     * of the previous one walk further along the order snapshotted at the first press; projects
     * passed through keep their place in the MRU order, so a pause "commits" only the final one.
     */
    cycle(direction: 1 | -1, now: number): RegistryEffects {
        if (this.tabs.length < 2) {
            return NO_EFFECTS;
        }
        let state = this.cycleState;
        if (!state || now - state.lastPressAt > CYCLE_COMMIT_MS) {
            state = { order: this.mruOrder(), index: 0, lastPressAt: now, origin: this.activeProjectId, restore: new Map() };
        } else {
            state.order = state.order.filter(id => this.get(id) !== undefined);
            for (const project of this.tabs) {
                if (!state.order.includes(project.id)) {
                    state.order.push(project.id);
                }
            }
            state.index = Math.max(0, state.order.indexOf(this.activeProjectId ?? ''));
        }
        const count = state.order.length;
        const index = (((state.index + direction) % count) + count) % count;
        const targetId = state.order[index];
        const target = this.tabs.find(project => project.id === targetId);
        const previous = this.activeProjectId;
        if (target && targetId !== state.origin && !state.restore.has(targetId)) {
            state.restore.set(targetId, target.lastActiveAt);
        }
        const effects = new EffectsBuilder();
        this.doActivate(targetId, now, effects);
        if (previous !== undefined && previous !== state.origin) {
            const restored = state.restore.get(previous);
            const record = this.tabs.find(project => project.id === previous);
            if (restored !== undefined && record) {
                record.lastActiveAt = restored;
            }
        }
        state.index = index;
        state.lastPressAt = now;
        this.cycleState = state;
        return effects.build();
    }

    /** Ctrl+Alt+N: 1-based tab number; no-op beyond the last tab. */
    switchTo(index: number, now: number): RegistryEffects {
        const project = this.tabs[Math.trunc(index) - 1];
        return project ? this.activate(project.id, now) : NO_EFFECTS;
    }

    /** Puts a warm project to sleep now. The active project is never hibernated. */
    hibernate(id: string): RegistryEffects {
        const project = this.tabs.find(candidate => candidate.id === id);
        if (!project || project.state !== 'warm') {
            return NO_EFFECTS;
        }
        const effects = new EffectsBuilder();
        this.hibernateRecord(project, effects);
        return effects.build();
    }

    configure(settings: ProjectsSettings): RegistryEffects {
        this.currentSettings = sanitizeSettings(settings);
        const effects = new EffectsBuilder();
        this.enforceWarmLimit(effects);
        return effects.build();
    }

    /** Hibernation timer: warm longer than hibernateAfterMs → hibernated (never busy or with unsaved editors). */
    tick(now: number): RegistryEffects {
        const after = this.currentSettings.hibernateAfterMs;
        if (after <= 0) {
            return NO_EFFECTS;
        }
        const effects = new EffectsBuilder();
        for (const project of this.tabs) {
            if (project.state === 'warm' && !isPinned(project) && now - project.warmSince >= after) {
                this.hibernateRecord(project, effects);
            }
        }
        return effects.build();
    }

    /**
     * The view reports its workspace root: binds a project created without one (welcome page),
     * or follows a view that switched its workspace in place.
     */
    bindRoot(id: string, root: string, name?: string): RegistryEffects {
        const project = this.tabs.find(candidate => candidate.id === id);
        const normalized = normalizeRoot(root);
        if (!project || normalized.length === 0 || project.root === normalized) {
            return NO_EFFECTS;
        }
        project.root = normalized;
        project.name = name ?? projectNameFromRoot(normalized);
        this.recentList = this.recentList.filter(entry => entry.root !== normalized);
        return { ...NO_EFFECTS, changed: true };
    }

    removeRecent(root: string): RegistryEffects {
        const normalized = normalizeRoot(root);
        const before = this.recentList.length;
        this.recentList = this.recentList.filter(entry => entry.root !== normalized);
        return this.recentList.length === before ? NO_EFFECTS : { ...NO_EFFECTS, changed: true };
    }

    /**
     * The shared renderer process died: every view is gone. The active project gets a new view,
     * the warm ones are hibernated. `destroy` lists the dead views (applied before `create`).
     */
    resetViews(): RegistryEffects {
        const destroy: string[] = [];
        for (const project of this.tabs) {
            if (project.state === 'warm') {
                project.state = 'hibernated';
                project.warmSince = 0;
                destroy.push(project.id);
            } else if (project.state === 'active') {
                destroy.push(project.id);
            }
        }
        const active = this.activeProjectId;
        return {
            ...(active !== undefined ? { show: active } : {}),
            hide: [],
            create: active !== undefined ? [active] : [],
            destroy,
            changed: true
        };
    }

    snapshot(): ProjectsSnapshot {
        const projects: ProjectInfo[] = this.tabs.map(project => ({
            id: project.id,
            name: project.name,
            root: project.root,
            color: project.color,
            state: project.state,
            lastActiveAt: project.lastActiveAt,
            failed: project.failed,
            busy: project.busy,
            dirtyGit: project.dirtyGit
        }));
        return { projects, activeId: this.activeProjectId, recent: this.recentList.map(entry => ({ ...entry })) };
    }

    toSession(): SessionData {
        return {
            version: SESSION_VERSION,
            tabs: this.tabs.map(project => ({
                id: project.id, name: project.name, root: project.root, color: project.color, lastActiveAt: project.lastActiveAt
            })),
            activeId: this.activeProjectId,
            recent: this.recentList.map(entry => ({ ...entry }))
        };
    }

    protected doActivate(id: string, now: number, effects: EffectsBuilder): void {
        const project = this.tabs.find(candidate => candidate.id === id);
        if (!project) {
            return;
        }
        if (this.activeProjectId === id) {
            if (project.failed) {
                project.failed = false;
                effects.changed = true;
            }
            return;
        }
        const previous = this.activeProjectId === undefined ? undefined : this.tabs.find(candidate => candidate.id === this.activeProjectId);
        if (previous) {
            previous.state = 'warm';
            previous.warmSince = now;
            effects.addHide(previous.id);
        }
        if (project.state === 'hibernated') {
            effects.addCreate(project.id);
        }
        project.state = 'active';
        project.warmSince = 0;
        project.lastActiveAt = now;
        project.failed = false;
        this.activeProjectId = id;
        effects.show = id;
        effects.changed = true;
        this.enforceWarmLimit(effects);
    }

    /** More warm projects than warmLimit → the least recently active ones sleep (except pinned ones). */
    protected enforceWarmLimit(effects: EffectsBuilder): void {
        const warm = this.tabs.filter(project => project.state === 'warm');
        let excess = warm.length - this.currentSettings.warmLimit;
        if (excess <= 0) {
            return;
        }
        const candidates = warm.filter(project => !isPinned(project)).sort((a, b) => a.lastActiveAt - b.lastActiveAt);
        for (const project of candidates) {
            if (excess <= 0) {
                break;
            }
            this.hibernateRecord(project, effects);
            excess--;
        }
    }

    protected hibernateRecord(project: ProjectRecord, effects: EffectsBuilder): void {
        project.state = 'hibernated';
        project.warmSince = 0;
        effects.addDestroy(project.id);
    }

    protected addRecent(entry: RecentProject): void {
        this.recentList = [entry, ...this.recentList.filter(candidate => candidate.root !== entry.root && candidate.id !== entry.id)]
            .slice(0, MAX_RECENT_PROJECTS);
    }

    protected pickColor(): string {
        return pickProjectColor([...this.tabs.map(project => project.color), ...this.recentList.map(entry => entry.color)]);
    }
}

/** Busy (a command runs) or unsaved editors: never hibernated automatically. */
function isPinned(project: ProjectRecord): boolean {
    return project.busy || project.dirtyEditors;
}

function sanitizeSettings(settings: ProjectsSettings): ProjectsSettings {
    const warmLimit = Number.isFinite(settings.warmLimit) ? Math.max(0, Math.trunc(settings.warmLimit)) : DEFAULT_PROJECTS_SETTINGS.warmLimit;
    const hibernateAfterMs = Number.isFinite(settings.hibernateAfterMs) ? Math.max(0, settings.hibernateAfterMs) : DEFAULT_PROJECTS_SETTINGS.hibernateAfterMs;
    return { warmLimit, hibernateAfterMs };
}
