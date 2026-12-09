import { inject, injectable } from '@theia/core/shared/inversify';
import { app } from '@theia/core/electron-shared/electron';
import type { BrowserWindow, WebPreferences } from '@theia/core/electron-shared/electron';
import { StopReason } from '@theia/core/lib/common/frontend-application-state';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { fileURLToPath } from 'url';
import {
    ActivationInfo, HelloResult, OpenProjectOptions, OpenUriRequest, ProjectFlagsUpdate, ProjectsSettings, ProjectsSnapshot
} from '../common/projects-protocol.js';
import { ProjectRegistry, RegistryEffects } from '../common/project-registry.js';
import { ForgeHome } from './forge-home.js';
import { ProjectWindowManager, withTimeout, VIEW_FLUSH_TIMEOUT_MS } from './project-window-manager.js';
import type { ProjectsConnection } from './projects-connection.js';

/** Hibernation timer period. */
export const HIBERNATION_TICK_MS = 30_000;

/** Test hook for e2e tests and benchmarks: `globalThis.__forgeProjectsTest` in the main process. */
export interface ForgeProjectsTestHook {
    snapshot(): ProjectsSnapshot;
    views(): { projectId: string; webContentsId: number; url: string; visible: boolean }[];
    open(path: string): Promise<string | undefined>;
    activate(id: string): Promise<void>;
    hibernate(id: string): Promise<void>;
    close(id: string): Promise<boolean>;
    configure(settings: ProjectsSettings): void;
    forgeHome(): string;
}

export interface ProjectHostOptions {
    /** Frontend URL of a project's view: `index.html?port=…&forgeProject=<id>#<root>`. */
    readonly viewUrl: (projectId: string, root: string) => string;
    /** webPreferences of Theia's main window (preload, context isolation, ...). */
    readonly webPreferences: WebPreferences;
}

interface ApplyOptions {
    /** Epoch ms of the user action (switch / wake measures). */
    readonly startedAt?: number;
    /** Created views report `kind: 'start'` (application start) instead of 'wake'. */
    readonly atStart?: boolean;
    /** The views in `destroy` are dead (renderer crash): no flush. */
    readonly dead?: boolean;
}

/**
 * The ProjectManager of docs/stage4-design.md: owns the registry (policy), ~/.forge (persistence)
 * and the per-view RPC connections, and applies the registry's effects to the views.
 */
@injectable()
export class ProjectManager {

    @inject(ProjectWindowManager)
    protected readonly windows!: ProjectWindowManager;

    readonly home = new ForgeHome();
    readonly registry = new ProjectRegistry(() => randomUUID());

    protected readonly connections = new Set<ProjectsConnection>();
    protected readonly byProject = new Map<string, ProjectsConnection>();
    protected readonly pendingActivation = new Map<string, ActivationInfo>();
    protected readonly pendingOpen = new Map<string, OpenUriRequest>();
    protected hostOptions: ProjectHostOptions | undefined;
    protected changeScheduled = false;
    protected hibernationTimer: ReturnType<typeof setInterval> | undefined;
    /** Set by the test hook (benchmarks): wins over the settings the views send from preferences. */
    protected testSettings: ProjectsSettings | undefined;
    protected recovering = false;
    protected windowClosing = false;
    protected windowCloseConfirmed = false;
    protected started = false;

    get isStarted(): boolean {
        return this.started;
    }

    /**
     * Application start: the host window exists. Restores the session (only the active tab gets a
     * view); `file` (`forge <path>`) is opened and activated on top of the restored tabs; an empty
     * session starts from Theia's most recent workspace, else a welcome tab.
     */
    async start(host: BrowserWindow, options: ProjectHostOptions, file?: string): Promise<void> {
        this.hostOptions = options;
        this.started = true;
        this.windows.attachHost(host, options.webPreferences);
        this.windows.setCloseHandler(event => this.onHostClose(host, event));
        this.windows.onDidChangeActiveView(() => this.updateTitle());
        this.windows.onDidRenderProcessGone(() => this.onRenderProcessGone());
        host.once('closed', () => this.stopTimer());
        app.on('will-quit', () => this.home.flushSync(this.registry.toSession()));
        this.installTestHook();

        const now = Date.now();
        const startedAt = Math.round(performance.timeOrigin);
        const session = await this.home.readSession();
        const target = file ? await resolveProjectPath(file) : undefined;
        if (target !== undefined) {
            this.registry.restore(session, now, { activate: false });
            this.apply(this.registry.open(target, now).effects, { startedAt, atStart: true });
        } else {
            this.apply(this.registry.restore(session, now), { startedAt, atStart: true });
        }
        if (this.registry.projects.length === 0) {
            const recent = await readTheiaRecentWorkspace();
            this.apply(this.registry.open(recent ?? '', now).effects, { startedAt, atStart: true });
        }
        this.hibernationTimer = setInterval(() => this.apply(this.registry.tick(Date.now())), HIBERNATION_TICK_MS);
    }

    /** `forge <path>` from a second instance, or Theia asking for a workspace window: a tab. */
    async openFromCli(file: string | undefined, cwd: string): Promise<void> {
        if (file) {
            await this.open(path.resolve(cwd, file));
        }
        this.windows.focusHost();
    }

    // --- connections ---

    registerConnection(connection: ProjectsConnection): void {
        this.connections.add(connection);
    }

    unregisterConnection(connection: ProjectsConnection): void {
        this.connections.delete(connection);
        if (connection.projectId !== undefined && this.byProject.get(connection.projectId) === connection) {
            this.byProject.delete(connection.projectId);
        }
    }

    async hello(connection: ProjectsConnection, projectId: string, root: string): Promise<HelloResult> {
        connection.projectId = projectId;
        this.byProject.set(projectId, connection);
        if (root) {
            this.apply(this.registry.bindRoot(projectId, root));
        }
        const state = await this.home.readState(projectId);
        const activation = this.pendingActivation.get(projectId);
        this.pendingActivation.delete(projectId);
        const pendingOpen = this.pendingOpen.get(projectId);
        this.pendingOpen.delete(projectId);
        return {
            snapshot: this.registry.snapshot(),
            state,
            ...(activation ? { activation } : {}),
            ...(pendingOpen ? { pendingOpen } : {})
        };
    }

    // --- operations (ProjectsServer) ---

    async open(target: string, options: OpenProjectOptions = {}): Promise<string | undefined> {
        const resolved = await resolveProjectPath(target);
        if (resolved === undefined) {
            return undefined;
        }
        const startedAt = options.startedAt ?? Date.now();
        const activate = options.activate !== false;
        const active = this.registry.active;
        if (activate && active && active.root === '' && !this.registry.findByRoot(resolved) && this.windows.getView(active.id)) {
            // The welcome tab (no workspace) becomes the project: reload its view with the folder.
            this.apply(this.registry.bindRoot(active.id, resolved));
            this.pendingActivation.set(active.id, { kind: 'wake', startedAt });
            this.windows.navigateView(active.id, this.viewUrl(active.id, resolved));
            return active.id;
        }
        const { id, effects } = this.registry.open(resolved, Date.now(), { activate });
        this.apply(effects, { startedAt });
        return id;
    }

    activate(projectId: string, startedAt: number = Date.now()): void {
        this.apply(this.registry.activate(projectId, Date.now()), { startedAt });
    }

    cycle(direction: 1 | -1, startedAt: number = Date.now()): void {
        this.apply(this.registry.cycle(direction, Date.now()), { startedAt });
    }

    switchTo(index: number, startedAt: number = Date.now()): void {
        this.apply(this.registry.switchTo(index, Date.now()), { startedAt });
    }

    /** Asks the view about unsaved editors, then closes the tab. The last tab is replaced by a welcome tab. */
    async close(projectId: string): Promise<boolean> {
        if (!this.registry.get(projectId)) {
            return false;
        }
        const confirmed = await this.windows.requestClose(projectId, StopReason.Close, () => this.activate(projectId));
        if (!confirmed || !this.registry.get(projectId)) {
            return confirmed;
        }
        this.apply(this.registry.close(projectId, Date.now()));
        if (this.registry.projects.length === 0) {
            this.apply(this.registry.open('', Date.now()).effects);
        }
        return true;
    }

    async hibernate(projectId: string): Promise<void> {
        this.apply(this.registry.hibernate(projectId));
        await this.windows.whenDestroyed(projectId);
    }

    move(projectId: string, toIndex: number): void {
        this.apply(this.registry.move(projectId, toIndex));
    }

    setFlags(projectId: string, flags: ProjectFlagsUpdate): void {
        this.apply(this.registry.setFlags(projectId, flags));
    }

    reportCommandFailed(projectRoot: string): void {
        this.apply(this.registry.markFailed(projectRoot));
    }

    configure(settings: ProjectsSettings): void {
        this.apply(this.registry.configure(this.testSettings ?? settings));
    }

    openInProject(projectId: string, request: OpenUriRequest, startedAt: number = Date.now()): void {
        if (!this.registry.get(projectId)) {
            return;
        }
        const connection = this.byProject.get(projectId);
        if (connection && this.registry.hasView(projectId)) {
            this.activate(projectId, startedAt);
            connection.client.openUri(request);
        } else {
            // Delivered by hello() once the (new) view is up.
            this.pendingOpen.set(projectId, request);
            this.activate(projectId, startedAt);
        }
    }

    removeRecent(root: string): void {
        this.apply(this.registry.removeRecent(root));
    }

    setStateEntries(projectId: string, entries: Readonly<Record<string, unknown>>): Promise<void> {
        return this.home.updateState(projectId, entries);
    }

    /** Restart (e.g. title bar style change): confirm with every view, then reload them. */
    async restartViews(): Promise<void> {
        if (!await this.confirmAll(StopReason.Restart)) {
            return;
        }
        await this.flushAll();
        for (const view of this.windows.liveViews) {
            view.appState = 'init';
            view.webContents.reload();
        }
    }

    /** theia:// URLs go to the active view. */
    activeWebContents(): Electron.WebContents | undefined {
        return this.windows.activeWebContents();
    }

    // --- effects ---

    protected apply(effects: RegistryEffects, options: ApplyOptions = {}): void {
        const startedAt = options.startedAt ?? Date.now();
        for (const id of effects.destroy) {
            this.pendingActivation.delete(id);
            this.windows.destroyView(id, options.dead ? { dead: true } : { flush: () => this.flushProject(id) })
                .catch(error => console.error(`Forge: cannot destroy the view of ${id}`, error));
        }
        const created = new Set(effects.create);
        const pendingCreates: Promise<void>[] = [];
        for (const id of effects.create) {
            this.pendingActivation.set(id, { kind: options.atStart ? 'start' : 'wake', startedAt });
            pendingCreates.push(this.createView(id));
        }
        const show = effects.show;
        if (show !== undefined) {
            if (created.has(show)) {
                // The view may wait for an earlier destroy of the same project (its state flush).
                Promise.all(pendingCreates).then(() => {
                    if (this.registry.activeId === show) {
                        this.windows.showView(show);
                    }
                }, error => console.error('Forge: cannot show a project view', error));
            } else {
                this.windows.showView(show);
                const connection = this.byProject.get(show);
                connection?.client.onDidActivate({ kind: 'switch', startedAt });
            }
        }
        for (const id of effects.hide) {
            this.windows.hideView(id);
        }
        if (effects.changed) {
            this.scheduleChanged();
        }
    }

    protected async createView(projectId: string): Promise<void> {
        await this.windows.whenDestroyed(projectId);
        const project = this.registry.get(projectId);
        if (!project || project.state === 'hibernated') {
            return;
        }
        this.windows.createView(projectId, this.viewUrl(projectId, project.root));
    }

    protected viewUrl(projectId: string, root: string): string {
        if (!this.hostOptions) {
            throw new Error('Forge: projects are not started');
        }
        return this.hostOptions.viewUrl(projectId, root);
    }

    protected async flushProject(projectId: string): Promise<void> {
        const connection = this.byProject.get(projectId);
        if (connection && !connection.isDisposed) {
            await connection.client.flushState();
        }
    }

    protected scheduleChanged(): void {
        if (this.changeScheduled) {
            return;
        }
        this.changeScheduled = true;
        queueMicrotask(() => {
            this.changeScheduled = false;
            const snapshot = this.registry.snapshot();
            for (const connection of this.connections) {
                if (connection.projectId !== undefined && !connection.isDisposed) {
                    connection.client.onDidChangeProjects(snapshot);
                }
            }
            this.home.scheduleSession(this.registry.toSession());
            this.updateTitle();
        });
    }

    protected updateTitle(): void {
        const active = this.registry.active;
        if (active) {
            this.windows.setTitle(active.name);
        }
    }

    protected onRenderProcessGone(): void {
        if (this.recovering) {
            return;
        }
        // Every view of the shared renderer reports it: recover once.
        this.recovering = true;
        setTimeout(() => {
            this.recovering = false;
            console.warn('Forge: the renderer process is gone, reloading the active project');
            this.apply(this.registry.resetViews(), { dead: true });
        }, 100);
    }

    // --- window close / quit ---

    protected onHostClose(host: BrowserWindow, event: Electron.Event): void {
        if (this.windowCloseConfirmed) {
            return;
        }
        event.preventDefault();
        if (this.windowClosing) {
            return;
        }
        this.windowClosing = true;
        this.closeAll().then(ok => {
            this.windowClosing = false;
            if (ok && !host.isDestroyed()) {
                this.windowCloseConfirmed = true;
                this.stopTimer();
                host.close();
            }
        }, error => {
            this.windowClosing = false;
            console.error('Forge: closing the window failed', error);
        });
    }

    /** Window close / Cmd+Q: confirm with every view, flush, write the session (tabs are kept), close the frontends. */
    protected async closeAll(): Promise<boolean> {
        if (!await this.confirmAll(StopReason.Close)) {
            return false;
        }
        await this.flushAll();
        this.home.flushSync(this.registry.toSession());
        await Promise.all(this.windows.liveViews.map(view => this.windows.sendAboutToClose(view.projectId)));
        return true;
    }

    /** The active view first; a hidden view that shows a dialog is brought to front. */
    protected async confirmAll(reason: StopReason): Promise<boolean> {
        const active = this.registry.activeId;
        const ids = this.windows.liveViews.map(view => view.projectId).sort((a, b) => (a === active ? -1 : b === active ? 1 : 0));
        for (const id of ids) {
            if (!await this.windows.requestClose(id, reason, () => this.activate(id))) {
                return false;
            }
        }
        return true;
    }

    protected async flushAll(): Promise<void> {
        await Promise.all(this.windows.liveViews.map(view => withTimeout(
            this.flushProject(view.projectId).catch(error => console.warn(`Forge: flushState of ${view.projectId} failed`, error)),
            VIEW_FLUSH_TIMEOUT_MS
        )));
    }

    protected stopTimer(): void {
        clearInterval(this.hibernationTimer);
        this.hibernationTimer = undefined;
    }

    protected installTestHook(): void {
        // No global type augmentation: the views have their own `window.__forgeProjectsTest` (another process).
        (globalThis as { __forgeProjectsTest?: ForgeProjectsTestHook }).__forgeProjectsTest = {
            snapshot: () => this.registry.snapshot(),
            views: () => this.windows.liveViews.map(view => ({
                projectId: view.projectId,
                webContentsId: view.webContents.id,
                url: view.webContents.getURL(),
                visible: view.view.getVisible()
            })),
            open: target => this.open(target),
            activate: async id => this.activate(id),
            hibernate: id => this.hibernate(id),
            close: id => this.close(id),
            configure: settings => {
                this.testSettings = settings;
                this.configure(settings);
            },
            forgeHome: () => this.home.baseDir
        };
    }
}

/** realpath of a folder or a workspace file; undefined for anything else. */
export async function resolveProjectPath(target: string): Promise<string | undefined> {
    if (!target) {
        return undefined;
    }
    try {
        const resolved = await fs.promises.realpath(path.resolve(target));
        const stat = await fs.promises.stat(resolved);
        if (stat.isDirectory() || (stat.isFile() && /\.(theia-workspace|code-workspace)$/.test(resolved))) {
            return resolved;
        }
    } catch {
        // Missing or unreadable.
    }
    return undefined;
}

/** The first existing entry of Theia's `recentworkspace.json` (`{ recentRoots: [<file uri>] }`). */
export async function readTheiaRecentWorkspace(): Promise<string | undefined> {
    const configDir = process.env.THEIA_CONFIG_DIR || path.join(os.homedir(), '.theia');
    try {
        const data: unknown = JSON.parse(await fs.promises.readFile(path.join(configDir, 'recentworkspace.json'), 'utf8'));
        const roots = typeof data === 'object' && data !== null && 'recentRoots' in data ? (data as { recentRoots: unknown }).recentRoots : undefined;
        if (Array.isArray(roots)) {
            for (const root of roots) {
                if (typeof root === 'string' && root.startsWith('file:')) {
                    const resolved = await resolveProjectPath(fileURLToPath(root));
                    if (resolved) {
                        return resolved;
                    }
                }
            }
        }
    } catch {
        // No recent workspace.
    }
    return undefined;
}
