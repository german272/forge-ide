import { inject, injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import URI from '@theia/core/lib/common/uri';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { TerminalWidget, TerminalWidgetOptions } from '@theia/terminal/lib/browser/base/terminal-widget';
import { TERMINAL_WIDGET_FACTORY_ID } from '@theia/terminal/lib/browser/terminal-widget-impl';
import {
    addTab, applyShellEvent, attachProcess, closeTab as closeTabInModel, emptyModel, getSession, getTab, hasRunningCommand as hasRunningCommandInModel,
    layoutSessionIds, neighbourTabId,
    orderScripts, removeSession, renameTab as renameTabInModel, scriptTab, sessionByProcess, sessionsNeedingRestart, setActiveSession as setActiveSessionInModel,
    setActiveTab, setBadge, setSplitSizes as setSplitSizesInModel, splitSession as splitSessionInModel, tabActivity as tabActivityInModel, tabOfSession,
    tabSessions, updateSession, type FinishedCommand, type TerminalModel
} from '../../common/terminal-model.js';
import { parsePersisted, restorableProcessIds, restoreModel, serializeModel, type PersistedTerminals } from '../../common/restore-state.js';
import { LONG_COMMAND_MS, TerminalPreferenceNames } from '../../common/terminal-preferences.js';
import { CrashLoopGuard } from '../../common/crash-loop-guard.js';
import type { AcquiredShell, ProjectScript, ShellEvent, ShellProfile, ShellState, SpawnOptions } from '../../common/terminal-protocol.js';
import type { SplitOrientation, TerminalActivity, TerminalSession, TerminalTab } from '../../common/terminal-types.js';
import type { FinishedAnyCommand, ForgeTerminalPanelController, ForgeTerminalService, ForgeTerminalTestHook, TerminalTask } from '../terminal-service-api.js';
import { ForgeTerminalClientImpl, ForgeTerminalPanelControllerProvider, ForgeTerminalServerProvider } from './terminal-client.js';

/** Theia TerminalWidget kind of Forge sessions: a failed attach does not silently spawn a Theia shell. */
export const FORGE_TERMINAL_KIND = 'forge';
/** DOM / widget id of a session's TerminalWidget (not `terminal-*`, which layout treats as Theia's own terminals). */
export function terminalWidgetId(sessionId: string): string {
    return `forge-terminal-widget-${sessionId}`;
}

const STATE_KEY = 'forge.terminal.state';
const PERSIST_DELAY_MS = 400;
const START_IDLE_TIMEOUT_MS = 500;
const MAX_BUFFERED_EVENTS = 32;

interface FinishEvent { readonly sessionId: string; readonly exitCode: number | undefined; readonly durationMs: number }

/**
 * The frontend hub of Forge terminals: owns the model (tabs, sessions, splits, indicators), talks to
 * the backend ForgeTerminalServer, creates Theia TerminalWidgets lazily and persists the set per project.
 * Startup work runs in an idle callback after the layout is ready; nothing here awaits RPC on the
 * startup path and no xterm exists until the panel asks for a widget.
 */
@injectable()
export class ForgeTerminalServiceImpl implements ForgeTerminalService {

    @inject(ForgeTerminalServerProvider) protected readonly serverProvider!: ForgeTerminalServerProvider;
    @inject(ForgeTerminalClientImpl) protected readonly client!: ForgeTerminalClientImpl;
    @inject(ForgeTerminalPanelControllerProvider) protected readonly panelProvider!: ForgeTerminalPanelControllerProvider;
    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(StorageService) protected readonly storage!: StorageService;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(EnvVariablesServer) protected readonly envVariables!: EnvVariablesServer;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;
    protected readonly onDidCreateWidgetEmitter = new Emitter<{ readonly sessionId: string; readonly widget: TerminalWidget }>();
    readonly onDidCreateWidget = this.onDidCreateWidgetEmitter.event;
    protected readonly onDidFinishCommandEmitter = new Emitter<FinishEvent>();
    readonly onDidFinishCommand = this.onDidFinishCommandEmitter.event;
    protected readonly onDidFinishAnyCommandEmitter = new Emitter<FinishedAnyCommand>();
    readonly onDidFinishAnyCommand = this.onDidFinishAnyCommandEmitter.event;
    protected readonly onDidChangePanelVisibilityEmitter = new Emitter<boolean>();
    /** Panel shown / hidden (the strip highlights the active tab only while the panel is visible). */
    readonly onDidChangePanelVisibility = this.onDidChangePanelVisibilityEmitter.event;

    protected model: TerminalModel = emptyModel();
    /** Breaks the exit → close → replacement loop when shells die at birth. */
    protected readonly crashLoopGuard = new CrashLoopGuard();
    protected crashLoopReported = false;
    protected root: string | undefined;
    protected scriptList: readonly ProjectScript[] = [];
    protected scriptOrder: readonly string[] = [];
    protected pinnedScripts: readonly string[] = [];
    protected profileList: readonly ShellProfile[] = [];
    protected storedPanelHeight: number | undefined;
    /** Instance id of the backend (saved with the state: process ids are valid only for the same backend). */
    protected backendId: string | undefined;

    protected readonly widgets = new Map<string, TerminalWidget>();
    protected readonly widgetPromises = new Map<string, Promise<TerminalWidget>>();
    /** Sessions waiting for a process (respawn after a restart, restart in progress). */
    protected readonly pendingProcesses = new Map<string, Promise<void>>();
    /** Terminals created by plugins / tasks / Theia and adopted into the strip: not persisted. */
    protected readonly adopted = new Set<string>();
    /** Shell events that arrived before their process was attached to a session. */
    protected readonly bufferedEvents = new Map<number, ShellEvent[]>();
    /** Process each widget was last attached to. */
    protected readonly attachedProcess = new WeakMap<TerminalWidget, number>();
    protected readonly toDispose = new DisposableCollection();

    protected readonly ready = new Deferred<void>();
    protected initializing: Promise<void> | undefined;
    protected persistTimer: ReturnType<typeof setTimeout> | undefined;
    protected panelSubscribed = false;
    /** The stored state was read (or there was none): from now on the model may be written back. */
    protected modelLoaded = false;
    /** The window is closing: the state was saved for the last time. */
    protected stopping = false;
    protected creatingReplacement = false;

    // ----------------------------------------------------------------------------- lifecycle

    /** Called once the layout is ready: schedules the real start in an idle callback. */
    scheduleStart(): void {
        this.installTestHook();
        const start = (): void => {
            this.ensureStarted().catch(error => console.error('Forge: could not start the terminals', error));
        };
        if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(start, { timeout: START_IDLE_TIMEOUT_MS });
        } else {
            setTimeout(start, 0);
        }
    }

    /** Starts the service now if the idle callback has not run yet (a command came first). */
    ensureStarted(): Promise<void> {
        if (!this.initializing) {
            this.initializing = this.initialize().then(() => this.ready.resolve(), error => {
                this.ready.resolve();
                throw error;
            });
        }
        return this.ready.promise;
    }

    protected async initialize(): Promise<void> {
        this.root = await this.resolveRoot();
        this.toDispose.push(this.client.onShellEventReceived(event => this.handleShellEvent(event)));
        this.toDispose.push(this.client.onScriptsChangedReceived(root => {
            if (root === this.root) {
                this.refreshScripts();
            }
        }));
        window.addEventListener('pagehide', () => this.stop());
        this.subscribePanel();

        const [raw, backendId] = await Promise.all([this.storage.getData<unknown>(this.stateKey()), this.fetchBackendId()]);
        this.backendId = backendId;
        const persisted = parsePersisted(raw);
        if (persisted && persisted.state.tabs.length > 0) {
            await this.restore(persisted);
        } else {
            this.modelLoaded = true;
            this.warm();
            await this.createFirstTab();
        }
        // Scripts and profiles are needed only when the panel / profile menu is shown.
        this.whenIdle(() => {
            this.refreshScripts();
            this.refreshProfiles();
        });
        this.whenIdle(() => this.prepareActiveWidget());
    }

    /**
     * Spec "Мгновенный первый терминал": the first click must show a ready prompt. Off the startup path
     * (idle, after the shell was acquired), the active tab's xterm is created and attached to its process
     * without being put into the DOM, so the replayed prompt is already in its buffer when the panel
     * shows it and the first show does not pay for creating the xterm.
     */
    protected async prepareActiveWidget(): Promise<void> {
        const tab = this.activeTab ?? this.model.tabs[0];
        const session = tab ? this.getSession(tab.activeSessionId) : undefined;
        if (!session || session.needsRestart || this.findWidget(session.id)) {
            return;
        }
        try {
            await this.pendingProcesses.get(session.id);
            if (this.getSession(session.id)?.processId !== undefined) {
                await this.getWidget(session.id);
            }
        } catch (error) {
            console.warn('Forge: could not prepare the first terminal', error);
        }
    }

    protected async restore(persisted: PersistedTerminals): Promise<void> {
        this.scriptOrder = persisted.scriptOrder ?? [];
        this.pinnedScripts = persisted.pinnedScripts ?? [];
        // Process ids are meaningful only if the same backend is still running (window reload, woken project).
        const processIds = restorableProcessIds(persisted, this.backendId);
        let alive = new Map<number, ShellState>();
        if (processIds.length > 0) {
            try {
                const states = await this.server.getStates(processIds);
                alive = new Map(states.map(state => [state.processId, state]));
            } catch (error) {
                console.warn('Forge: could not query terminal states', error);
            }
        }
        const restored = restoreModel(persisted.state, alive);
        this.storedPanelHeight = restored.panelHeight;
        this.setModel(restored.model, false);
        this.modelLoaded = true;
        this.warm();
        // The active tab first: it is the one a click on the strip opens.
        const activeIds = new Set(this.activeTab ? layoutSessionIds(this.activeTab.layout) : []);
        const order = [...restored.respawn].sort((a, b) => Number(activeIds.has(b)) - Number(activeIds.has(a)));
        for (const sessionId of order) {
            this.trackProcess(sessionId, this.respawn(sessionId, undefined));
        }
        if (this.model.tabs.length === 0) {
            await this.createFirstTab();
        }
    }

    protected async createFirstTab(): Promise<void> {
        try {
            await this.doCreateTab({ activate: false });
        } catch (error) {
            console.error('Forge: could not start the first terminal', error);
        }
    }

    protected get server(): ReturnType<ForgeTerminalServerProvider> {
        return this.serverProvider();
    }

    protected warm(): void {
        if (this.root) {
            this.server.warm(this.root).catch(error => console.warn('Forge: could not warm a shell', error));
        }
    }

    protected async resolveRoot(): Promise<string | undefined> {
        const roots = await this.workspaceService.roots;
        const root = roots[0]?.resource;
        return root ? root.path.fsPath() : undefined;
    }

    protected async defaultCwd(): Promise<string> {
        if (this.root) {
            return this.root;
        }
        try {
            return new URI(await this.envVariables.getHomeDirUri()).path.fsPath();
        } catch {
            return '/';
        }
    }

    protected stateKey(): string {
        return this.root ? `${STATE_KEY}:${this.root}` : STATE_KEY;
    }

    protected async fetchBackendId(): Promise<string | undefined> {
        try {
            return await this.server.getInstanceId();
        } catch (error) {
            console.warn('Forge: could not get the terminal backend id', error);
            return undefined;
        }
    }

    protected whenIdle(callback: () => void): void {
        if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(callback, { timeout: 2000 });
        } else {
            setTimeout(callback, 0);
        }
    }

    // ----------------------------------------------------------------------------- panel

    protected get panel(): ForgeTerminalPanelController | undefined {
        try {
            return this.panelProvider();
        } catch (error) {
            console.error('Forge: could not resolve the terminal panel', error);
            return undefined;
        }
    }

    get panelVisible(): boolean {
        return this.panelSubscribed ? this.panel?.isVisible ?? false : false;
    }

    protected subscribePanel(): void {
        if (this.panelSubscribed) {
            return;
        }
        const panel = this.panel;
        if (!panel) {
            return;
        }
        this.panelSubscribed = true;
        this.toDispose.push(panel.onDidChangeVisibility(visible => {
            if (visible && this.model.activeTabId) {
                this.clearBadge(this.model.activeTabId);
            }
            this.onDidChangePanelVisibilityEmitter.fire(visible);
        }));
    }

    // ----------------------------------------------------------------------------- model access

    get tabs(): readonly TerminalTab[] {
        return this.model.tabs;
    }

    get activeTabId(): string | undefined {
        return this.model.activeTabId;
    }

    protected get activeTab(): TerminalTab | undefined {
        return getTab(this.model, this.model.activeTabId);
    }

    /** Snapshot of the whole model (strip, test hook). */
    get snapshot(): TerminalModel {
        return this.model;
    }

    getTab(tabId: string): TerminalTab | undefined {
        return getTab(this.model, tabId);
    }

    getSession(sessionId: string): TerminalSession | undefined {
        return getSession(this.model, sessionId);
    }

    tabActivity(tabId: string): TerminalActivity {
        return tabActivityInModel(this.model, tabId);
    }

    tabOf(sessionId: string): TerminalTab | undefined {
        return tabOfSession(this.model, sessionId);
    }

    get scripts(): readonly ProjectScript[] {
        return orderScripts(this.scriptList, this.scriptOrder, this.pinnedScripts);
    }

    /** Pinned script ids (the panel marks pinned buttons). */
    get pinnedScriptIds(): readonly string[] {
        return this.pinnedScripts;
    }

    get profiles(): readonly ShellProfile[] {
        return this.profileList;
    }

    get panelHeight(): number | undefined {
        return this.storedPanelHeight;
    }

    get hasRunningCommand(): boolean {
        return hasRunningCommandInModel(this.model);
    }

    set panelHeight(height: number | undefined) {
        if (height !== this.storedPanelHeight) {
            this.storedPanelHeight = height;
            this.schedulePersist();
        }
    }

    /** Whether the session is a terminal adopted from a plugin / task (no Forge process control). */
    isAdopted(sessionId: string): boolean {
        return this.adopted.has(sessionId);
    }

    protected setModel(model: TerminalModel, persist = true): void {
        if (model === this.model) {
            return;
        }
        this.model = model;
        if (persist) {
            this.schedulePersist();
        }
        this.onDidChangeEmitter.fire();
    }

    // ----------------------------------------------------------------------------- tabs

    async createTab(options: { readonly cwd?: string; readonly profile?: string; readonly activate?: boolean; readonly focus?: boolean } = {}): Promise<TerminalTab> {
        const early = !this.modelLoaded;
        await this.ensureStarted();
        const active = this.activeTab ?? this.model.tabs[0];
        if (early && active && options.cwd === undefined && options.profile === undefined) {
            // Asked for "a terminal" before the restored set was known (e.g. the panel restored visible and
            // found no tabs yet): the project already has one, so show it instead of adding a duplicate.
            if (options.activate !== false) {
                await this.activateTab(active.id, { focus: options.focus ?? true });
            }
            return this.getTab(active.id) ?? active;
        }
        // A terminal asked for by hand gives automatic closing another chance.
        this.crashLoopGuard.reset();
        return this.doCreateTab(options);
    }

    /** Resolves once the stored terminals are restored (or the first terminal is created). */
    get whenReady(): Promise<void> {
        return this.ready.promise;
    }

    protected async doCreateTab(options: { readonly cwd?: string; readonly profile?: string; readonly activate?: boolean; readonly focus?: boolean }): Promise<TerminalTab> {
        const cwd = options.cwd ?? await this.defaultCwd();
        const shell = await this.acquire({ cwd, profile: options.profile });
        const activate = options.activate !== false;
        const { model, value } = addTab(this.model, { cwd, processId: shell.processId, shell: shell.shell, profile: options.profile, activity: 'idle', activate });
        this.setModel(model);
        this.replayBufferedEvents(shell.processId);
        if (activate) {
            await this.activateTab(value.tab.id, { focus: options.focus ?? true });
        }
        return this.getTab(value.tab.id) ?? value.tab;
    }

    async activateTab(tabId: string, options: { readonly focus?: boolean; readonly startTime?: number } = {}): Promise<void> {
        if (!this.getTab(tabId)) {
            return;
        }
        this.setModel(setBadge(setActiveTab(this.model, tabId), tabId, false));
        this.subscribePanel();
        const panel = this.panel;
        if (panel) {
            await panel.show(tabId, { focus: options.focus ?? true, startTime: options.startTime });
        } else {
            console.warn('Forge: no terminal panel is bound; the tab is activated in the model only');
        }
    }

    /** Makes the tab active in the model without showing the panel (e.g. before "Open in Editor"). */
    selectTab(tabId: string): void {
        this.setModel(setActiveTab(this.model, tabId));
    }

    async toggleTab(tabId: string, startTime?: number): Promise<void> {
        this.subscribePanel();
        const panel = this.panel;
        if (panel?.isVisible && this.model.activeTabId === tabId) {
            await panel.hide(startTime);
            return;
        }
        await this.activateTab(tabId, { focus: true, startTime });
    }

    /** Alt+F12-like toggle of the panel on the active tab (Theia's toggle-terminal command). */
    async togglePanel(): Promise<void> {
        await this.ensureStarted();
        const tabId = this.model.activeTabId ?? this.model.tabs[0]?.id;
        if (tabId) {
            await this.toggleTab(tabId);
        } else {
            await this.createTab({});
        }
    }

    async closeTab(tabId: string): Promise<void> {
        const tab = this.getTab(tabId);
        if (!tab) {
            return;
        }
        const sessions = tabSessions(this.model, tab);
        this.setModel(closeTabInModel(this.model, tabId).model);
        for (const session of sessions) {
            this.releaseSession(session);
        }
        await this.ensureOneTab();
    }

    async closeOtherTabs(tabId: string): Promise<void> {
        for (const tab of [...this.model.tabs]) {
            if (tab.id !== tabId) {
                await this.closeTab(tab.id);
            }
        }
    }

    /** "The project always has at least one terminal": closing the last one quietly prepares a new one. */
    protected async ensureOneTab(): Promise<void> {
        if (this.model.tabs.length > 0 || this.creatingReplacement) {
            return;
        }
        this.creatingReplacement = true;
        try {
            const panel = this.panel;
            if (panel?.isVisible) {
                await panel.hide();
            }
            await this.doCreateTab({ activate: false });
        } catch (error) {
            console.error('Forge: could not prepare a new terminal', error);
        } finally {
            this.creatingReplacement = false;
        }
    }

    renameTab(tabId: string, name: string): void {
        this.setModel(renameTabInModel(this.model, tabId, name));
    }

    async restartTab(tabId: string): Promise<void> {
        const tab = this.getTab(tabId);
        if (!tab) {
            return;
        }
        await Promise.all(tabSessions(this.model, tab).map(session => this.restartSession(session.id)));
    }

    async restartAll(): Promise<void> {
        await Promise.all(sessionsNeedingRestart(this.model).map(session => this.restartSession(session.id)));
    }

    async nextTab(): Promise<void> {
        await this.stepTab(1);
    }

    async previousTab(): Promise<void> {
        await this.stepTab(-1);
    }

    protected async stepTab(step: number): Promise<void> {
        await this.ensureStarted();
        const tabId = neighbourTabId(this.model, step);
        if (tabId) {
            await this.activateTab(tabId, { focus: true });
        }
    }

    clearBadge(tabId: string): void {
        this.setModel(setBadge(this.model, tabId, false));
    }

    // ----------------------------------------------------------------------------- scripts

    async runScript(scriptId: string, options: { readonly restart?: boolean } = {}): Promise<TerminalTab> {
        await this.ensureStarted();
        let script = this.scriptList.find(candidate => candidate.id === scriptId);
        if (!script) {
            await this.refreshScriptsNow();
            script = this.scriptList.find(candidate => candidate.id === scriptId);
        }
        return this.runInScriptTab(scriptId, script, options);
    }

    async runTask(task: TerminalTask, options: { readonly restart?: boolean } = {}): Promise<TerminalTab> {
        await this.ensureStarted();
        return this.runInScriptTab(task.id, task, options);
    }

    /** Opens (or reruns in) the script tab of `scriptId`, or starts `script` in a new named tab. */
    protected async runInScriptTab(scriptId: string, script: TerminalTask | undefined, options: { readonly restart?: boolean }): Promise<TerminalTab> {
        const existing = scriptTab(this.model, scriptId);
        if (existing) {
            const session = tabSessions(this.model, existing).find(candidate => candidate.scriptId === scriptId);
            if (session && (options.restart || session.processId === undefined || session.needsRestart)) {
                await this.restartSession(session.id);
            } else if (session && session.activity !== 'running' && session.processId !== undefined) {
                // Finished (✓ / ✕): run it again in the same shell.
                const command = script?.command ?? session.command;
                if (command) {
                    await this.server.runCommand(session.processId, command);
                }
            }
            await this.activateTab(existing.id, { focus: true });
            return this.getTab(existing.id) ?? existing;
        }
        if (!script) {
            throw new Error(`Unknown project script: ${scriptId}`);
        }
        const shell = await this.acquire({ cwd: script.cwd, command: script.command });
        const { model, value } = addTab(this.model, {
            cwd: script.cwd, processId: shell.processId, shell: shell.shell, name: script.name, nameLocked: true,
            scriptId, command: script.command, kind: 'script', activity: 'idle'
        });
        this.setModel(model);
        this.replayBufferedEvents(shell.processId);
        await this.activateTab(value.tab.id, { focus: true });
        return this.getTab(value.tab.id) ?? value.tab;
    }

    async stopScript(scriptId: string): Promise<void> {
        const tab = scriptTab(this.model, scriptId);
        if (!tab) {
            return;
        }
        const processIds = tabSessions(this.model, tab)
            .flatMap(session => session.activity === 'running' && session.processId !== undefined ? [session.processId] : []);
        await Promise.all(processIds.map(processId => this.server.interrupt(processId)));
    }

    setScriptOrder(scriptIds: readonly string[], pinned: readonly string[]): void {
        this.scriptOrder = [...scriptIds];
        this.pinnedScripts = [...pinned];
        this.schedulePersist();
        this.onDidChangeEmitter.fire();
    }

    protected refreshScripts(): void {
        this.refreshScriptsNow().catch(error => console.warn('Forge: could not list project scripts', error));
    }

    protected async refreshScriptsNow(): Promise<void> {
        if (!this.root) {
            return;
        }
        this.scriptList = await this.server.listScripts(this.root);
        this.onDidChangeEmitter.fire();
    }

    protected refreshProfiles(): void {
        this.server.listProfiles().then(profiles => {
            this.profileList = profiles;
            this.onDidChangeEmitter.fire();
        }, error => console.warn('Forge: could not list shell profiles', error));
    }

    /** Profiles, loading them first if the idle refresh has not happened yet (profile menu). */
    async loadProfiles(): Promise<readonly ShellProfile[]> {
        if (this.profileList.length === 0) {
            await this.ensureStarted();
            this.profileList = await this.server.listProfiles();
            this.onDidChangeEmitter.fire();
        }
        return this.profileList;
    }

    // ----------------------------------------------------------------------------- sessions

    async splitSession(sessionId: string, orientation: SplitOrientation): Promise<TerminalSession> {
        await this.ensureStarted();
        const session = this.getSession(sessionId);
        if (!session) {
            throw new Error(`Unknown terminal session: ${sessionId}`);
        }
        const cwd = session.cwd || await this.defaultCwd();
        const shell = await this.acquire({ cwd, profile: session.profile });
        const { model, value } = splitSessionInModel(this.model, sessionId, orientation, { cwd, processId: shell.processId, shell: shell.shell, profile: session.profile, activity: 'idle' });
        if (!value) {
            // The tab was closed meanwhile.
            this.server.kill(shell.processId).catch(() => undefined);
            throw new Error(`Terminal session ${sessionId} is gone`);
        }
        this.setModel(model);
        this.replayBufferedEvents(shell.processId);
        return value;
    }

    async closeSession(sessionId: string): Promise<void> {
        const session = this.getSession(sessionId);
        if (!session) {
            return;
        }
        this.setModel(removeSession(this.model, sessionId).model);
        this.releaseSession(session);
        await this.ensureOneTab();
    }

    setSplitSizes(tabId: string, path: readonly number[], sizes: readonly number[]): void {
        this.setModel(setSplitSizesInModel(this.model, tabId, path, sizes));
    }

    setActiveSession(sessionId: string): void {
        this.setModel(setActiveSessionInModel(this.model, sessionId));
    }

    async restartSession(sessionId: string): Promise<void> {
        const pending = this.pendingProcesses.get(sessionId);
        if (pending) {
            await pending;
        }
        const session = this.getSession(sessionId);
        if (!session || this.adopted.has(sessionId)) {
            return;
        }
        const script = session.scriptId ? this.scriptList.find(candidate => candidate.id === session.scriptId) : undefined;
        const command = session.scriptId ? script?.command ?? session.command : session.needsRestart ? session.command : undefined;
        const restart = this.respawn(sessionId, command);
        this.trackProcess(sessionId, restart);
        await restart;
    }

    /** New process for an existing session (respawn after an IDE restart, restart), re-attaching its widget. */
    protected async respawn(sessionId: string, command: string | undefined): Promise<void> {
        const session = this.getSession(sessionId);
        if (!session) {
            return;
        }
        const oldProcessId = session.processId;
        const shell = await this.acquire({ cwd: session.cwd, profile: session.profile, command });
        if (!this.getSession(sessionId)) {
            // Closed while the shell was starting.
            this.server.kill(shell.processId).catch(() => undefined);
            return;
        }
        let model = attachProcess(this.model, sessionId, shell.processId, shell.shell);
        if (command) {
            model = updateSession(model, sessionId, { command });
        }
        this.setModel(model);
        this.replayBufferedEvents(shell.processId);
        const widget = this.findWidget(sessionId);
        if (widget && this.attachedProcess.get(widget) !== shell.processId) {
            if (this.attachedProcess.has(widget)) {
                widget.resetTerminal();
            }
            await this.startWidget(sessionId, widget, shell.processId);
        }
        if (oldProcessId !== undefined && oldProcessId !== shell.processId) {
            this.server.kill(oldProcessId).catch(() => undefined);
        }
    }

    protected trackProcess(sessionId: string, promise: Promise<void>): void {
        const tracked = promise.catch(error => {
            console.error(`Forge: could not start a shell for terminal ${sessionId}`, error);
            if (this.getSession(sessionId)) {
                this.setModel(updateSession(this.model, sessionId, { activity: 'stopped', needsRestart: true }));
            }
        }).finally(() => {
            if (this.pendingProcesses.get(sessionId) === tracked) {
                this.pendingProcesses.delete(sessionId);
            }
        });
        this.pendingProcesses.set(sessionId, tracked);
    }

    protected acquire(options: SpawnOptions): Promise<AcquiredShell> {
        return this.server.acquire(this.root !== undefined ? { ...options, projectRoot: this.root } : options);
    }

    /** Kills the process and disposes the widget of a session that left the model. */
    protected releaseSession(session: TerminalSession): void {
        const adopted = this.adopted.delete(session.id);
        if (!adopted && session.processId !== undefined) {
            this.server.kill(session.processId).catch(error => console.warn('Forge: could not kill a terminal process', error));
        }
        const widget = this.widgets.get(session.id);
        this.widgets.delete(session.id);
        this.widgetPromises.delete(session.id);
        if (widget && !widget.isDisposed) {
            widget.dispose();
        }
    }

    // ----------------------------------------------------------------------------- widgets

    getWidget(sessionId: string): Promise<TerminalWidget> {
        const existing = this.findWidget(sessionId);
        if (existing) {
            return Promise.resolve(existing);
        }
        let promise = this.widgetPromises.get(sessionId);
        if (!promise) {
            promise = this.createWidget(sessionId);
            this.widgetPromises.set(sessionId, promise);
            promise.catch(() => this.widgetPromises.delete(sessionId));
        }
        return promise;
    }

    findWidget(sessionId: string): TerminalWidget | undefined {
        const widget = this.widgets.get(sessionId);
        return widget && !widget.isDisposed ? widget : undefined;
    }

    sessionOfWidget(widget: TerminalWidget): string | undefined {
        for (const [sessionId, candidate] of this.widgets) {
            if (candidate === widget) {
                return sessionId;
            }
        }
        return undefined;
    }

    protected async createWidget(sessionId: string): Promise<TerminalWidget> {
        const session = this.getSession(sessionId);
        if (!session) {
            throw new Error(`Unknown terminal session: ${sessionId}`);
        }
        const options: TerminalWidgetOptions & { readonly id: string } = {
            id: terminalWidgetId(sessionId),
            title: this.tabOf(sessionId)?.name,
            cwd: session.cwd,
            useServerTitle: false,
            destroyTermOnClose: true,
            isTransient: true,
            kind: FORGE_TERMINAL_KIND
        };
        const widget = await this.widgetManager.getOrCreateWidget<TerminalWidget>(TERMINAL_WIDGET_FACTORY_ID, options);
        this.registerWidget(sessionId, widget);
        // Attach in the background: the panel can parent the widget right away and the replayed output
        // (the warm shell's prompt) arrives a moment later.
        const attach = async (): Promise<void> => {
            await this.pendingProcesses.get(sessionId);
            const processId = this.getSession(sessionId)?.processId;
            if (processId !== undefined && this.attachedProcess.get(widget) !== processId) {
                await this.startWidget(sessionId, widget, processId);
            }
        };
        attach().catch(error => console.error(`Forge: could not attach terminal ${sessionId}`, error));
        return widget;
    }

    protected registerWidget(sessionId: string, widget: TerminalWidget): void {
        this.widgets.set(sessionId, widget);
        widget.onDidDispose(() => this.onWidgetDisposed(sessionId, widget));
        this.onDidCreateWidgetEmitter.fire({ sessionId, widget });
    }

    protected async startWidget(sessionId: string, widget: TerminalWidget, processId: number): Promise<void> {
        this.attachedProcess.set(widget, processId);
        try {
            await widget.start(processId);
        } catch (error) {
            console.warn(`Forge: terminal ${sessionId} lost its process`, error);
            if (this.getSession(sessionId)?.processId === processId) {
                this.setModel(updateSession(this.model, sessionId, { activity: 'stopped', processId: undefined, needsRestart: true }));
            }
        }
    }

    protected onWidgetDisposed(sessionId: string, widget: TerminalWidget): void {
        if (this.widgets.get(sessionId) !== widget) {
            return;
        }
        this.widgets.delete(sessionId);
        this.widgetPromises.delete(sessionId);
        // Disposing a TerminalWidget kills its process (e.g. its editor tab was closed): the session goes too.
        if (this.getSession(sessionId)) {
            this.closeSession(sessionId).catch(error => console.error('Forge: could not close a terminal', error));
        }
    }

    // ----------------------------------------------------------------------------- adoption

    /**
     * A terminal created outside Forge (plugin `createTerminal`, a task, Theia's own commands) is about to
     * be shown: it becomes a tab of the strip instead of a widget in Theia's bottom panel.
     */
    async adoptWidget(widget: TerminalWidget, reveal: { readonly focus: boolean }): Promise<void> {
        const known = this.sessionOfWidget(widget);
        if (known) {
            const tab = this.tabOf(known);
            if (tab) {
                this.setModel(setActiveSessionInModel(this.model, known));
                await this.activateTab(tab.id, { focus: reveal.focus });
            }
            return;
        }
        await this.ensureStarted();
        const processId = validProcessId(widget.terminalId);
        const name = widget.title.label || 'Terminal';
        const { model, value } = addTab(this.model, { cwd: this.root ?? '/', processId, name, nameLocked: true, activity: 'idle' });
        const sessionId = value.session.id;
        this.adopted.add(sessionId);
        this.setModel(model);
        this.registerWidget(sessionId, widget);
        widget.onDidOpen(() => {
            const id = validProcessId(widget.terminalId);
            if (id !== undefined && this.getSession(sessionId)) {
                this.setModel(updateSession(this.model, sessionId, { processId: id, activity: 'idle' }));
            }
        });
        let lastTitle = name;
        const onTitle = (): void => {
            const tab = this.tabOf(sessionId);
            const title = widget.title.label;
            // Follow the plugin's title unless the user renamed the tab.
            if (tab && title && title !== lastTitle && tab.name === lastTitle) {
                this.setModel(renameTabInModel(this.model, tab.id, title));
            }
            lastTitle = title;
        };
        widget.title.changed.connect(onTitle);
        widget.onTerminalDidClose(() => {
            if (this.getSession(sessionId)) {
                this.setModel(updateSession(this.model, sessionId, { activity: 'stopped', processId: undefined, exitCode: widget.exitStatus?.code }));
            }
        });
        await this.activateTab(value.tab.id, { focus: reveal.focus });
    }

    // ----------------------------------------------------------------------------- shell events

    protected handleShellEvent(event: ShellEvent): void {
        if (this.stopping) {
            // The window is closing and the backend may already be killing shells: keep the saved set intact.
            return;
        }
        if (event.kind === 'commandFinished') {
            this.fireFinishedAny(event.processId, event.exitCode, event.projectRoot);
        }
        if (!sessionByProcess(this.model, event.processId)) {
            // Its acquire() result is still on its way (or a pooled shell): keep it for a moment.
            const buffer = this.bufferedEvents.get(event.processId) ?? [];
            buffer.push(event);
            if (buffer.length > MAX_BUFFERED_EVENTS) {
                buffer.shift();
            }
            this.bufferedEvents.set(event.processId, buffer);
            if (this.bufferedEvents.size > MAX_BUFFERED_EVENTS) {
                const oldest = this.bufferedEvents.keys().next().value;
                if (oldest !== undefined) {
                    this.bufferedEvents.delete(oldest);
                }
            }
            return;
        }
        this.applyEvent(event);
    }

    protected fireFinishedAny(processId: number, exitCode: number | undefined, projectRoot: string | undefined): void {
        // A process whose acquire() result is still in flight is not in the model yet: its root tells.
        const own = sessionByProcess(this.model, processId) !== undefined
            || (projectRoot !== undefined && this.root !== undefined && projectRoot === this.root);
        this.onDidFinishAnyCommandEmitter.fire({ projectRoot, exitCode, own });
    }

    protected replayBufferedEvents(processId: number): void {
        const events = this.bufferedEvents.get(processId);
        this.bufferedEvents.delete(processId);
        for (const event of events ?? []) {
            this.applyEvent(event);
        }
    }

    protected applyEvent(event: ShellEvent): void {
        const session = sessionByProcess(this.model, event.processId);
        if (!session) {
            return;
        }
        const visibleTabId = this.panelVisible ? this.model.activeTabId : undefined;
        const { model, value } = applyShellEvent(this.model, event, { visibleTabId });
        // A prompt changes at most the indicator: not worth a storage write.
        this.setModel(model, event.kind !== 'prompt');
        if (value) {
            this.onDidFinishCommandEmitter.fire({ sessionId: value.sessionId, exitCode: value.exitCode, durationMs: value.durationMs });
            this.notifyFinished(value);
        }
        if (event.kind === 'exit' && session.kind === 'shell' && !this.adopted.has(session.id) && !value) {
            // The user typed `exit`: the terminal closes, as in WebStorm.
            if (!this.crashLoopGuard.allow(Date.now())) {
                // Shells keep dying right away: keep the ended terminal instead of respawning in a loop.
                if (this.crashLoopGuard.isTripped && !this.crashLoopReported) {
                    this.crashLoopReported = true;
                    console.error(`Forge: shells keep exiting right after start (last: code ${event.exitCode ?? '-'}, signal ${event.signal ?? '-'}); not starting new ones automatically`);
                }
                return;
            }
            this.closeSession(session.id).catch(error => console.error('Forge: could not close an exited terminal', error));
        }
    }

    protected notifyFinished(finished: FinishedCommand): void {
        if (!finished.badged || finished.durationMs < LONG_COMMAND_MS) {
            return;
        }
        if (this.panelVisible && document.hasFocus()) {
            return;
        }
        if (!this.preferences.get<boolean>(TerminalPreferenceNames.NOTIFY_LONG_COMMANDS, true) || typeof Notification === 'undefined') {
            return;
        }
        const tab = this.getTab(finished.tabId);
        const status = finished.exitCode === undefined || finished.exitCode === 0 ? 'finished' : `failed (exit code ${finished.exitCode})`;
        try {
            const notification = new Notification(`${tab?.name ?? 'Terminal'}: ${status}`, {
                body: finished.command ?? '',
                tag: `forge-terminal-${finished.tabId}`
            });
            notification.onclick = () => {
                window.focus();
                notification.close();
                this.activateTab(finished.tabId, { focus: true }).catch(error => console.error('Forge: could not show a terminal', error));
            };
        } catch (error) {
            console.warn('Forge: could not show an OS notification', error);
        }
    }

    // ----------------------------------------------------------------------------- persistence

    protected schedulePersist(): void {
        if (!this.modelLoaded) {
            return;
        }
        if (this.persistTimer !== undefined) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = setTimeout(() => this.persistNow(), PERSIST_DELAY_MS);
    }

    flushState(): void {
        this.persistNow();
    }

    async releaseWarm(): Promise<void> {
        if (this.root) {
            await this.server.releaseWarm(this.root);
        }
    }

    async killProject(root: string): Promise<void> {
        if (this.root !== undefined && root === this.root) {
            // Closing this project: save the set and stop following its shells, so their exits neither close
            // the tabs (restored grey / respawned next time) nor make ensureOneTab() spawn a replacement.
            this.stop();
        }
        await this.server.killProject(root);
    }

    /** Window closing / reloading: saves the set one last time and ignores further process exits. */
    stop(): void {
        if (!this.stopping) {
            this.persistNow();
            this.stopping = true;
        }
    }

    protected persistNow(): void {
        if (this.persistTimer !== undefined) {
            clearTimeout(this.persistTimer);
            this.persistTimer = undefined;
        }
        if (!this.modelLoaded || this.stopping) {
            return;
        }
        const data: PersistedTerminals = {
            state: serializeModel(this.model, { panelHeight: this.storedPanelHeight, exclude: id => this.adopted.has(id) }),
            ...(this.backendId !== undefined ? { backendId: this.backendId } : {}),
            scriptOrder: this.scriptOrder,
            pinnedScripts: this.pinnedScripts
        };
        this.storage.setData(this.stateKey(), data).catch(error => console.warn('Forge: could not save the terminals', error));
    }

    // ----------------------------------------------------------------------------- test hook

    protected installTestHook(): void {
        const hook: ForgeTerminalTestHook = {
            bufferText: sessionId => bufferText(this.findWidget(sessionId)),
            tabs: () => this.model.tabs,
            sessions: () => Object.values(this.model.sessions),
            send: async (sessionId, text) => {
                const widget = this.findWidget(sessionId);
                if (widget) {
                    widget.sendText(text);
                    return;
                }
                const processId = this.getSession(sessionId)?.processId;
                if (processId !== undefined) {
                    await this.server.runCommand(processId, text.replace(/\r?\n$/, ''));
                }
            }
        };
        (window as unknown as { __forgeTerminalTest?: ForgeTerminalTestHook }).__forgeTerminalTest = hook;
    }
}

function validProcessId(id: number | undefined): number | undefined {
    return typeof id === 'number' && id >= 0 ? id : undefined;
}

interface XtermLike {
    readonly buffer: { readonly active: { readonly length: number; getLine(index: number): { translateToString(trimRight?: boolean): string } | undefined } };
}

/** Text of the xterm buffer (scrollback + screen); WebGL rendering does not put it into the DOM. */
function bufferText(widget: TerminalWidget | undefined): string {
    if (!widget || !('getTerminal' in widget) || typeof widget.getTerminal !== 'function') {
        return '';
    }
    const terminal = (widget.getTerminal as () => XtermLike).call(widget);
    const buffer = terminal.buffer.active;
    const lines: string[] = [];
    for (let index = 0; index < buffer.length; index++) {
        lines.push(buffer.getLine(index)?.translateToString(true) ?? '');
    }
    return lines.join('\n').replace(/\s+$/, '');
}
