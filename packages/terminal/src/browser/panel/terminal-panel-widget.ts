import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { BaseWidget, BoxLayout, BoxPanel, Message, TabBar, Widget } from '@theia/core/lib/browser/widgets/widget';
import { CommandService } from '@theia/core/lib/common/command';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { MenuPath } from '@theia/core/lib/common/menu';
import { QuickInputService, QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { ForgeTerminalCommands } from '@forge/core';
import { leafIds } from '../../common/split-layout.js';
import type { TerminalTab } from '../../common/terminal-types.js';
import { ForgeTerminalService, TerminalDom } from '../terminal-service-api.js';
import { TerminalEditorHost, TerminalEditorHosts } from './editor-host.js';
import { HeaderActions, HeaderModel, PanelHeader } from './panel-header.js';
import {
    LazyTerminalService, PANEL_PANE_CONTEXT_MENU, PANEL_TAB_CONTEXT_MENU, THEIA_MAXIMIZED_CLASS
} from './panel-symbols.js';
import { SessionPane, SessionPaneHandlers, TabView } from './tab-view.js';
import { focusTerminal } from './terminal-focus.js';

/** How long a show keeps waiting for a lazily created terminal widget before giving up on focus. */
const FOCUS_WAIT_MS = 5000;

export interface FirstShowEvent {
    readonly sessionId: string;
    readonly widget: TerminalWidget;
}

interface PendingFocus {
    readonly sessionId: string;
    readonly resolve: () => void;
}

/**
 * The Terminal tool window (Theia widget id `forge-terminal-panel`), docked in the bottom area:
 * a header (tabs, actions) above the active tab's split panes. Only the shown tab's
 * terminals are attached to the DOM; other tabs' widgets stay detached (xterm keeps buffering
 * and renders when shown). Nothing here awaits an RPC on the show path.
 */
@injectable()
export class TerminalPanelWidget extends BaseWidget {

    @inject(LazyTerminalService) protected readonly serviceRef!: LazyTerminalService;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer!: ContextMenuRenderer;
    @inject(CommandService) protected readonly commands!: CommandService;
    @inject(TerminalEditorHosts) protected readonly editorHosts!: TerminalEditorHosts;
    @inject(QuickInputService) @optional() protected readonly quickInput: QuickInputService | undefined;

    protected header!: PanelHeader;
    protected readonly body = new BoxPanel({ direction: 'top-to-bottom', spacing: 0 });
    protected readonly emptyNode = document.createElement('div');
    protected readonly panes = new Map<string, SessionPane>();
    protected readonly views = new Map<string, TabView>();
    protected currentView: TabView | undefined;
    protected requestedTabId: string | undefined;
    protected lastServiceTabId: string | undefined;
    protected dirty = true;
    protected renderScheduled = false;
    protected subscribed = false;
    protected readonly creating = new Set<string>();
    protected readonly shownSessions = new Set<string>();
    protected pendingFocus: PendingFocus | undefined;
    protected readonly watchedTabBars = new WeakSet<TabBar<Widget>>();

    protected readonly onDidShowEmitter = new Emitter<void>();
    protected readonly onDidHideEmitter = new Emitter<void>();
    protected readonly onDidShowSessionEmitter = new Emitter<FirstShowEvent>();
    /** After-show (the bottom panel or this tab became visible), after rendering. */
    readonly onDidShow: Event<void> = this.onDidShowEmitter.event;
    readonly onDidHide: Event<void> = this.onDidHideEmitter.event;
    /** A session's terminal widget is shown for the first time in this window. */
    readonly onDidShowSessionFirstTime: Event<FirstShowEvent> = this.onDidShowSessionEmitter.event;

    @postConstruct()
    protected init(): void {
        this.id = TerminalDom.PANEL_ID;
        this.title.label = 'Terminal';
        this.title.caption = 'Terminal';
        this.title.iconClass = 'forge-icon forge-icon-terminal';
        this.title.closable = false;
        this.addClass('forge-terminal-panel');
        this.node.tabIndex = -1;

        this.header = new PanelHeader(this.headerActions());
        this.body.addClass('forge-terminal-panel-body');
        this.emptyNode.className = 'forge-terminal-panel-empty';
        const newButton = document.createElement('button');
        newButton.type = 'button';
        newButton.className = 'forge-terminal-button';
        newButton.textContent = 'New Terminal';
        newButton.addEventListener('click', () => void this.service.createTab({ activate: true, focus: true }));
        this.emptyNode.append(newButton);
        this.emptyNode.hidden = true;
        this.body.node.appendChild(this.emptyNode);

        const layout = new BoxLayout({ direction: 'top-to-bottom', spacing: 0 });
        BoxLayout.setStretch(this.header, 0);
        BoxLayout.setStretch(this.body, 1);
        layout.addWidget(this.header);
        layout.addWidget(this.body);
        this.layout = layout;
        this.toDispose.pushAll([this.onDidShowEmitter, this.onDidHideEmitter, this.onDidShowSessionEmitter]);
    }

    protected get service(): ForgeTerminalService {
        return this.serviceRef();
    }

    protected ensureSubscribed(): void {
        if (this.subscribed) {
            return;
        }
        this.subscribed = true;
        const service = this.service;
        this.toDispose.pushAll([
            service.onDidChange(() => this.scheduleRender()),
            service.onDidCreateWidget(() => this.scheduleRender()),
            this.editorHosts.onDidChange(() => this.scheduleRender())
        ]);
    }

    // ---------------------------------------------------------------- public API (controller, commands)

    /** The tab shown: the one asked for by the last show, else the service's active tab. */
    get currentTab(): TerminalTab | undefined {
        const service = this.service;
        return (this.requestedTabId !== undefined ? service.getTab(this.requestedTabId) : undefined)
            ?? (service.activeTabId !== undefined ? service.getTab(service.activeTabId) : undefined)
            ?? service.tabs[0];
    }

    /** Session that gets focus in the shown tab. */
    get activeSessionId(): string | undefined {
        const tab = this.currentTab;
        if (!tab) {
            return undefined;
        }
        const ids = leafIds(tab.layout);
        return ids.includes(tab.activeSessionId) ? tab.activeSessionId : ids[0];
    }

    setTab(tabId: string): void {
        this.ensureSubscribed();
        this.requestedTabId = tabId;
        this.lastServiceTabId = this.service.activeTabId;
        if (this.isVisible) {
            this.render();
        } else {
            this.dirty = true;
        }
    }

    /**
     * Focuses the shown tab's active session. Resolves at once for a created terminal; on the first
     * show it resolves once the lazily created widget is attached and focused.
     */
    focusActiveSession(): Promise<void> {
        if (this.dirty && this.isVisible) {
            this.render();
        }
        const sessionId = this.activeSessionId;
        const widget = sessionId !== undefined && !this.editorHosts.has(sessionId) ? this.panes.get(sessionId)?.hostedTerminal : undefined;
        if (widget) {
            focusTerminal(widget);
            return Promise.resolve();
        }
        // Keep focus inside the panel meanwhile (the shell waits for the panel to become active).
        this.node.focus();
        if (sessionId === undefined || !this.creating.has(sessionId)) {
            return Promise.resolve();
        }
        return new Promise<void>(resolve => {
            this.pendingFocus?.resolve();
            const pending: PendingFocus = { sessionId, resolve };
            this.pendingFocus = pending;
            setTimeout(() => this.settleFocus(pending), FOCUS_WAIT_MS);
        });
    }

    protected settleFocus(pending: PendingFocus): void {
        if (this.pendingFocus === pending) {
            this.pendingFocus = undefined;
            pending.resolve();
        }
    }

    get maximized(): boolean {
        return this.shell.bottomPanel.hasClass(THEIA_MAXIMIZED_CLASS);
    }

    /** Pinned script ids (from the service once it exposes them, else what the panel set). */
    /** Moves a session's terminal into an editor tab (or back, if it is there already). */
    async toggleEditorTab(sessionId: string): Promise<void> {
        if (this.editorHosts.has(sessionId)) {
            this.returnFromEditor(sessionId);
            return;
        }
        const widget = await this.service.getWidget(sessionId);
        if (widget.isDisposed) {
            return;
        }
        this.panes.get(sessionId)?.release();
        const host = new TerminalEditorHost(sessionId, this.service.tabOf(sessionId)?.name ?? 'Terminal');
        host.host(widget);
        this.editorHosts.add(host);
        await this.shell.addWidget(host, { area: 'main' });
        await this.shell.activateWidget(host.id);
        this.scheduleRender();
    }

    returnFromEditor(sessionId: string): void {
        const host = this.editorHosts.get(sessionId);
        if (!host) {
            return;
        }
        host.close();
        this.service.setActiveSession(sessionId);
        if (this.isVisible) {
            this.render();
            void this.focusActiveSession();
        } else {
            this.dirty = true;
        }
    }

    /** Re-renders on the next frame (e.g. the maximize state changed). */
    refresh(): void {
        this.scheduleRender();
    }

    isInEditor(sessionId: string): boolean {
        return this.editorHosts.has(sessionId);
    }

    // ---------------------------------------------------------------- lifecycle

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.ensureSubscribed();
        this.watchHostTabBar();
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.ensureSubscribed();
        // Model changes while hidden only mark the panel dirty; a warm show with no changes renders nothing.
        if (this.dirty) {
            this.render();
        }
        this.watchHostTabBar();
        this.onDidShowEmitter.fire();
    }

    protected override onAfterHide(msg: Message): void {
        super.onAfterHide(msg);
        this.onDidHideEmitter.fire();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        void this.focusActiveSession();
    }

    /**
     * The panel draws its own header ("Terminal: tabs… actions"), so the bottom area's tab bar is
     * hidden while the panel is its current tab (it comes back for other bottom tool windows).
     */
    protected watchHostTabBar(): void {
        const tabBar = this.shell.getTabBarFor(this);
        if (!tabBar) {
            return;
        }
        if (!this.watchedTabBars.has(tabBar)) {
            this.watchedTabBars.add(tabBar);
            tabBar.currentChanged.connect(() => this.syncHostTabBar(tabBar));
        }
        this.syncHostTabBar(tabBar);
    }

    protected syncHostTabBar(tabBar: TabBar<Widget>): void {
        const hide = tabBar.currentTitle?.owner === this && this.shell.getAreaFor(this) === 'bottom';
        if (tabBar.isHidden !== hide) {
            tabBar.setHidden(hide);
        }
    }

    // ---------------------------------------------------------------- rendering

    protected scheduleRender(): void {
        if (!this.isVisible) {
            this.dirty = true;
            return;
        }
        if (this.renderScheduled) {
            return;
        }
        this.renderScheduled = true;
        requestAnimationFrame(() => {
            this.renderScheduled = false;
            if (this.isVisible) {
                this.render();
            } else {
                this.dirty = true;
            }
        });
    }

    protected render(): void {
        if (!this.isVisible || this.isDisposed) {
            this.dirty = true;
            return;
        }
        this.dirty = false;
        const service = this.service;
        if (service.activeTabId !== this.lastServiceTabId) {
            this.lastServiceTabId = service.activeTabId;
            this.requestedTabId = undefined;
        }
        const tab = this.currentTab;
        this.header.setModel(this.headerModel(tab));
        this.renderBody(tab);
        this.renderEditorHosts();
        this.disposeStale();
    }

    protected headerModel(tab: TerminalTab | undefined): HeaderModel {
        const service = this.service;
        return {
            tabs: service.tabs.map(entry => ({
                id: entry.id,
                name: entry.name,
                activity: service.tabActivity(entry.id),
                badge: entry.badge,
                active: entry.id === tab?.id
            })),
            showRestartAll: service.tabs.some(entry => leafIds(entry.layout).some(id => service.getSession(id)?.needsRestart)),
            hasProfiles: service.profiles.length > 1
        };
    }

    protected renderBody(tab: TerminalTab | undefined): void {
        if (!tab) {
            this.showView(undefined);
            this.emptyNode.hidden = false;
            return;
        }
        this.emptyNode.hidden = true;
        let view = this.views.get(tab.id);
        if (view && view.key !== TabView.keyOf(tab.id, tab.layout)) {
            this.detachView(view);
            view.dispose();
            this.views.delete(tab.id);
            view = undefined;
        }
        if (view) {
            view.applySizes(tab.layout);
        } else {
            const tabId = tab.id;
            view = new TabView(tabId, tab.layout, sessionId => this.paneOf(sessionId), (path, sizes) => this.service.setSplitSizes(tabId, path, sizes));
            this.views.set(tabId, view);
        }
        this.showView(view);
        const ids = leafIds(tab.layout);
        for (const sessionId of ids) {
            this.updatePane(sessionId, tab.activeSessionId === sessionId && ids.length > 1);
        }
    }

    protected showView(view: TabView | undefined): void {
        if (this.currentView !== view && this.currentView) {
            this.detachView(this.currentView);
        }
        this.currentView = view;
        if (view && view.root.parent !== this.body) {
            this.body.addWidget(view.root);
        }
    }

    protected detachView(view: TabView): void {
        if (!view.root.isDisposed && view.root.parent === this.body) {
            view.root.parent = null;
        }
    }

    protected paneOf(sessionId: string): SessionPane {
        let pane = this.panes.get(sessionId);
        if (!pane || pane.isDisposed) {
            pane = new SessionPane(sessionId, this.paneHandlers);
            this.panes.set(sessionId, pane);
        }
        return pane;
    }

    protected updatePane(sessionId: string, active: boolean): void {
        const pane = this.paneOf(sessionId);
        const session = this.service.getSession(sessionId);
        const inEditor = this.editorHosts.has(sessionId);
        pane.setState({ stopped: !!session?.needsRestart, command: session?.command, movedToEditor: inEditor, active });
        if (inEditor) {
            return;
        }
        const widget = this.service.findWidget(sessionId);
        if (widget && !widget.isDisposed) {
            this.hostIn(pane, widget);
        } else if (session && !session.needsRestart && (session.processId !== undefined || session.activity !== 'stopped') && !this.creating.has(sessionId)) {
            this.createWidget(sessionId);
        }
    }

    protected createWidget(sessionId: string): void {
        this.creating.add(sessionId);
        this.service.getWidget(sessionId).then(widget => {
            this.creating.delete(sessionId);
            if (this.isDisposed || widget.isDisposed) {
                return;
            }
            const shown = this.isVisible && !!this.currentView?.panes.some(pane => pane.sessionId === sessionId) && !this.editorHosts.has(sessionId);
            if (shown) {
                this.hostIn(this.paneOf(sessionId), widget);
            } else {
                this.dirty = true;
            }
        }, error => {
            this.creating.delete(sessionId);
            console.error(`Forge: could not open terminal ${sessionId}`, error);
            if (this.pendingFocus?.sessionId === sessionId) {
                this.settleFocus(this.pendingFocus);
            }
        });
    }

    protected hostIn(pane: SessionPane, widget: TerminalWidget): void {
        pane.host(widget);
        if (!pane.isVisible) {
            return;
        }
        if (!this.shownSessions.has(pane.sessionId)) {
            this.shownSessions.add(pane.sessionId);
            this.onDidShowSessionEmitter.fire({ sessionId: pane.sessionId, widget });
        }
        const pending = this.pendingFocus;
        if (pending && pending.sessionId === pane.sessionId) {
            focusTerminal(widget);
            this.settleFocus(pending);
        }
    }

    protected renderEditorHosts(): void {
        for (const host of this.editorHosts.all()) {
            const tab = this.service.tabOf(host.sessionId);
            if (tab) {
                host.setLabel(tab.name);
            }
            const widget = this.service.findWidget(host.sessionId);
            if (widget && !widget.isDisposed && !host.hostedTerminal) {
                this.panes.get(host.sessionId)?.release();
                host.host(widget);
            }
        }
    }

    /** Disposes panes, views and editor tabs of sessions and tabs that no longer exist. */
    protected disposeStale(): void {
        const service = this.service;
        const sessions = new Set<string>();
        const tabs = new Set<string>();
        for (const tab of service.tabs) {
            tabs.add(tab.id);
            leafIds(tab.layout).forEach(id => sessions.add(id));
        }
        for (const [tabId, view] of this.views) {
            if (!tabs.has(tabId)) {
                this.detachView(view);
                view.dispose();
                this.views.delete(tabId);
                if (this.currentView === view) {
                    this.currentView = undefined;
                }
            }
        }
        for (const [sessionId, pane] of this.panes) {
            if (!sessions.has(sessionId)) {
                pane.dispose();
                this.panes.delete(sessionId);
                this.shownSessions.delete(sessionId);
            }
        }
        for (const host of this.editorHosts.all()) {
            if (!sessions.has(host.sessionId)) {
                host.release();
                host.dispose();
            }
        }
    }

    // ---------------------------------------------------------------- user actions

    protected readonly paneHandlers: SessionPaneHandlers = {
        onActivate: sessionId => {
            const tab = this.service.tabOf(sessionId);
            if (tab && tab.activeSessionId !== sessionId) {
                this.service.setActiveSession(sessionId);
            }
        },
        onRestart: sessionId => {
            this.service.restartSession(sessionId).catch(error => console.error('Forge: could not restart the terminal', error));
        },
        onReturnFromEditor: sessionId => this.returnFromEditor(sessionId),
        onContextMenu: (sessionId, event) => this.showContextMenu(PANEL_PANE_CONTEXT_MENU, sessionId, event)
    };

    protected headerActions(): HeaderActions {
        const report = (what: string) => (error: unknown) => console.error(`Forge: could not ${what}`, error);
        return {
            activateTab: tabId => this.service.activateTab(tabId, { focus: true }).catch(report('show the terminal')),
            closeTab: tabId => this.service.closeTab(tabId).catch(report('close the terminal')),
            renameTab: tabId => this.execute(ForgeTerminalCommands.RENAME, tabId),
            tabContextMenu: (tabId, event) => this.showContextMenu(PANEL_TAB_CONTEXT_MENU, tabId, event),
            newTab: () => this.service.createTab({ activate: true, focus: true }).catch(report('create a terminal')),
            chooseProfile: () => this.chooseProfile().catch(report('create a terminal')),
            restartAll: () => this.service.restartAll().catch(report('restart the terminals')),
            toggleMaximized: () => this.execute(ForgeTerminalCommands.TOGGLE_MAXIMIZED),
            hide: () => this.execute(ForgeTerminalCommands.HIDE_PANEL)
        };
    }

    protected execute(commandId: string, ...args: unknown[]): void {
        this.commands.executeCommand(commandId, ...args).catch(error => console.error(`Forge: command ${commandId} failed`, error));
    }

    protected showContextMenu(menuPath: MenuPath, id: string, event: MouseEvent): void {
        const context = event.target instanceof HTMLElement ? event.target : this.node;
        this.contextMenuRenderer.render({ menuPath, anchor: { x: event.clientX, y: event.clientY }, args: [id], context, includeAnchorArg: false });
    }

    protected async chooseProfile(): Promise<void> {
        const profiles = this.service.profiles;
        if (!this.quickInput || profiles.length === 0) {
            await this.service.createTab({ activate: true, focus: true });
            return;
        }
        interface ProfileItem extends QuickPickItem { readonly profileId: string }
        const items: ProfileItem[] = profiles.map(profile => ({
            label: profile.label,
            description: profile.isDefault ? `${profile.path} (default)` : profile.path,
            profileId: profile.id
        }));
        const picked = await this.quickInput.showQuickPick(items, { placeholder: 'New terminal with profile' });
        if (picked) {
            await this.service.createTab({ profile: picked.profileId, activate: true, focus: true });
        }
    }

    override dispose(): void {
        if (this.isDisposed) {
            return;
        }
        this.pendingFocus?.resolve();
        this.pendingFocus = undefined;
        for (const view of this.views.values()) {
            this.detachView(view);
            view.dispose();
        }
        this.views.clear();
        for (const pane of this.panes.values()) {
            pane.dispose();
        }
        this.panes.clear();
        super.dispose();
    }
}
