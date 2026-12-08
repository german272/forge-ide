import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ContextKey, ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { SplitPanel, Widget } from '@theia/core/lib/browser/widgets/widget';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { ForgeMeasure, ForgeTerminalContextKeys, ToolWindowId } from '@forge/core';
import { LayoutEvents } from '@forge/layout/lib/browser/layout-events';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import {
    ESC_ARM_MS, hasVisibleText, INITIAL_PANEL_STATE, measureStart, PanelEffect, PanelEvent, PanelState, reducePanel
} from '../../common/panel-state.js';
import { TerminalPreferenceNames } from '../../common/terminal-preferences.js';
import { ForgeTerminalPanelController, TerminalDom } from '../terminal-service-api.js';
import { TerminalEditorHost, TerminalEditorHosts } from './editor-host.js';
import { afterPaint, latestToggleMark, recordMeasure } from './panel-measures.js';
import { LazyTerminalService, TerminalPanelWidgetFactory } from './panel-symbols.js';
import { isAltScreen, xtermOf } from './terminal-focus.js';
import type { TerminalPanelWidget } from './terminal-panel-widget.js';

/** A first prompt is timed from the action that showed the terminal if it happened this recently. */
const RECENT_START_MS = 3000;
/** Give up waiting for the first prompt (the shell may print nothing). */
const FIRST_PROMPT_TIMEOUT_MS = 10_000;
/** Lines scanned for the first prompt. */
const FIRST_PROMPT_SCAN_LINES = 500;

interface PendingShow {
    readonly start: number;
    readonly focus: boolean;
}

/**
 * Show / hide / focus of the terminal panel, its measures, Esc and auto-hide, the terminal context
 * keys and the per-project panel height. Showing and hiding go through layout's ToolWindowManager,
 * so Alt+F12, Ctrl+` and the stripe button behave exactly like a stripe tool window.
 */
@injectable()
export class TerminalPanelControllerImpl implements ForgeTerminalPanelController, FrontendApplicationContribution {

    @inject(LazyTerminalService) protected readonly serviceRef!: LazyTerminalService;
    @inject(TerminalPanelWidgetFactory) protected readonly panelFactory!: () => TerminalPanelWidget;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;
    @inject(ContextKeyService) protected readonly contextKeys!: ContextKeyService;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(LayoutEvents) protected readonly layoutEvents!: LayoutEvents;
    @inject(TerminalEditorHosts) protected readonly editorHosts!: TerminalEditorHosts;

    protected state: PanelState = INITIAL_PANEL_STATE;
    protected panel: TerminalPanelWidget | undefined;
    protected readonly visibilityEmitter = new Emitter<boolean>();
    readonly onDidChangeVisibility: Event<boolean> = this.visibilityEmitter.event;

    protected pendingShow: PendingShow | undefined;
    protected pendingHide: number | undefined;
    protected lastConsumedMark = -1;
    protected recentStart: { readonly start: number; readonly at: number } | undefined;

    protected focusKey!: ContextKey<boolean>;
    protected altScreenKey!: ContextKey<boolean>;
    protected escArmedKey!: ContextKey<boolean>;
    protected focusedSession: string | undefined;
    protected altScreenListener: Disposable = Disposable.NULL;
    protected escaping = false;
    protected editorFocusedWhileEscaping = false;
    protected armTimer: ReturnType<typeof setTimeout> | undefined;
    protected appliedHeight: number | undefined;
    protected readonly toDispose = new DisposableCollection();

    @postConstruct()
    protected init(): void {
        this.focusKey = this.contextKeys.createKey<boolean>(ForgeTerminalContextKeys.FOCUS, false);
        this.altScreenKey = this.contextKeys.createKey<boolean>(ForgeTerminalContextKeys.ALT_SCREEN, false);
        this.escArmedKey = this.contextKeys.createKey<boolean>(ForgeTerminalContextKeys.ESC_ARMED, false);
    }

    onStart(): void {
        const doc = this.shell.node.ownerDocument;
        const win = doc.defaultView ?? window;
        doc.addEventListener('focusin', this.onFocusIn, true);
        doc.addEventListener('focusout', this.onFocusOut, true);
        win.addEventListener('keydown', this.onKeyDown, true);
        this.toDispose.pushAll([
            Disposable.create(() => {
                doc.removeEventListener('focusin', this.onFocusIn, true);
                doc.removeEventListener('focusout', this.onFocusOut, true);
                win.removeEventListener('keydown', this.onKeyDown, true);
            }),
            this.shell.onDidChangeActiveWidget(({ newValue }) => this.onActiveWidgetChanged(newValue ?? undefined)),
            this.layoutEvents.onDidChangePanels(() => this.onPanelsChanged()),
            this.serviceRef().onDidChange(() => this.syncHeight())
        ]);
        this.watchBottomHandle();
        this.syncHeight();
    }

    onStop(): void {
        this.toDispose.dispose();
    }

    /** Called when the (singleton) panel widget is created, by whoever creates it first. */
    connect(panel: TerminalPanelWidget): void {
        if (this.panel === panel) {
            return;
        }
        this.panel = panel;
        panel.onDidShow(() => this.onPanelShown(panel));
        panel.onDidHide(() => this.onPanelHidden());
        panel.onDidShowSessionFirstTime(({ widget }) => this.measureFirstPrompt(widget));
    }

    protected ensurePanel(): TerminalPanelWidget {
        return this.panel ?? this.panelFactory();
    }

    // ---------------------------------------------------------------- ForgeTerminalPanelController

    get isVisible(): boolean {
        return !!this.panel?.isVisible;
    }

    async show(tabId: string, options: { readonly focus?: boolean; readonly startTime?: number } = {}): Promise<void> {
        const focus = options.focus ?? true;
        const start = options.startTime ?? performance.now();
        this.recentStart = { start, at: performance.now() };
        const panel = this.ensurePanel();
        panel.setTab(tabId);
        this.serviceRef().clearBadge(tabId);
        if (panel.isVisible) {
            if (focus) {
                await panel.focusActiveSession();
            }
            return;
        }
        const pending: PendingShow = { start, focus };
        this.pendingShow = pending;
        this.syncHeight();
        try {
            await this.toolWindows.show(ToolWindowId.TERMINAL, focus);
        } finally {
            if (this.pendingShow === pending) {
                this.pendingShow = undefined;
            }
        }
    }

    async hide(startTime?: number): Promise<void> {
        if (!this.isVisible) {
            return;
        }
        const start = startTime ?? performance.now();
        this.pendingHide = start;
        try {
            await this.toolWindows.hide(ToolWindowId.TERMINAL);
        } finally {
            if (this.pendingHide === start) {
                this.pendingHide = undefined;
            }
        }
    }

    focus(): void {
        if (this.panel?.isVisible) {
            void this.panel.focusActiveSession();
        }
    }

    // ---------------------------------------------------------------- commands

    get maximized(): boolean {
        return !!this.panel?.maximized;
    }

    async toggleMaximized(): Promise<void> {
        const panel = this.ensurePanel();
        if (panel.isVisible) {
            this.shell.toggleMaximized(panel);
            return;
        }
        const tab = panel.currentTab;
        if (tab) {
            await this.show(tab.id, { focus: true });
        } else {
            await this.toolWindows.show(ToolWindowId.TERMINAL, true);
        }
        if (panel.isVisible && !panel.maximized) {
            this.shell.toggleMaximized(panel);
        }
    }

    /** Session whose xterm has focus (in the panel or in an editor tab). */
    get focusedSessionId(): string | undefined {
        return this.focusedSession;
    }

    /** Active session of the shown tab (without creating the panel). */
    get activeSessionId(): string | undefined {
        if (this.panel) {
            return this.panel.activeSessionId;
        }
        const service = this.serviceRef();
        const tab = (service.activeTabId !== undefined ? service.getTab(service.activeTabId) : undefined) ?? service.tabs[0];
        return tab?.activeSessionId;
    }

    /** Esc goes to the editor: focus in a panel terminal that does not show a full-screen app. */
    canEscapeToEditor(): boolean {
        const sessionId = this.focusedSession;
        return sessionId !== undefined && this.isVisible && !this.editorHosts.has(sessionId)
            && !isAltScreen(this.serviceRef().findWidget(sessionId));
    }

    escapeToEditor(): void {
        const sessionId = this.focusedSession;
        if (sessionId === undefined) {
            return;
        }
        this.dispatch({ type: 'escapeInTerminal', altScreen: isAltScreen(this.serviceRef().findWidget(sessionId)) });
    }

    /** The second Esc (or the command): hides the panel, timed from now. */
    hideFromCommand(): Promise<void> {
        return this.hide(performance.now());
    }

    // ---------------------------------------------------------------- state machine

    protected get autoHide(): boolean {
        return this.preferences.get<boolean>(TerminalPreferenceNames.AUTO_HIDE, false) === true;
    }

    protected dispatch(event: PanelEvent): void {
        const transition = reducePanel(this.state, event, { autoHide: this.autoHide });
        const wasArmed = this.state.escArmed;
        this.state = transition.state;
        if (wasArmed !== this.state.escArmed) {
            this.escArmedKey.set(this.state.escArmed);
            if (this.armTimer !== undefined) {
                clearTimeout(this.armTimer);
                this.armTimer = undefined;
            }
            if (this.state.escArmed) {
                this.armTimer = setTimeout(() => this.dispatch({ type: 'disarm' }), ESC_ARM_MS);
            }
        }
        for (const effect of transition.effects) {
            this.runEffect(effect);
        }
    }

    protected runEffect(effect: PanelEffect): void {
        const panel = this.panel;
        switch (effect) {
            case 'focusEditor':
                this.focusEditorByEscape().catch(error => console.error('Forge: could not focus the editor', error));
                break;
            case 'passToTerminal': {
                const widget = this.focusedSession !== undefined ? this.serviceRef().findWidget(this.focusedSession) : undefined;
                widget?.sendText('\x1b');
                break;
            }
            case 'hidePanel':
                this.hide(performance.now()).catch(error => console.error('Forge: could not hide the terminal panel', error));
                break;
            case 'maximize':
                // After the bottom panel finished expanding: maximizing re-parents it.
                void this.shell.pendingUpdates.then(() => {
                    if (panel && panel.isVisible && !panel.maximized) {
                        this.shell.toggleMaximized(panel);
                    }
                });
                break;
            case 'unmaximize':
                // Out of the hide message being processed; not toggleMaximized(widget): that reveals it again.
                setTimeout(() => {
                    if (panel?.maximized && !panel.isVisible) {
                        this.shell.doToggleMaximized(this.shell.bottomPanel);
                    }
                }, 0);
                break;
        }
    }

    protected async focusEditorByEscape(): Promise<void> {
        this.escaping = true;
        this.editorFocusedWhileEscaping = false;
        try {
            await this.toolWindows.focusEditor();
        } finally {
            this.escaping = false;
        }
        if (!this.editorFocusedWhileEscaping) {
            // No editor open (focus just left the terminal): the second Esc still hides the panel.
            this.dispatch({ type: 'editorFocused', byEscape: true });
        }
    }

    protected onActiveWidgetChanged(widget: Widget | undefined): void {
        if (!widget) {
            return;
        }
        if (this.shell.getAreaFor(widget) === 'main' && !(widget instanceof TerminalEditorHost)) {
            if (this.escaping) {
                this.editorFocusedWhileEscaping = true;
            }
            this.dispatch({ type: 'editorFocused', byEscape: this.escaping });
        } else if (!this.escaping) {
            this.dispatch({ type: 'disarm' });
        }
    }

    protected onPanelsChanged(): void {
        const maximized = this.maximized;
        if (maximized !== this.state.maximized) {
            this.dispatch({ type: 'maximizeChanged', maximized });
            this.panel?.refresh();
        }
    }

    protected readonly onKeyDown = (event: KeyboardEvent): void => {
        if (this.state.escArmed && event.key !== 'Escape') {
            this.dispatch({ type: 'disarm' });
        }
    };

    protected readonly onFocusIn = (event: FocusEvent): void => {
        this.updateFocusedSession();
        if (this.state.escArmed && !this.escaping && event.target instanceof Node && !this.shell.mainPanel.node.contains(event.target)) {
            this.dispatch({ type: 'disarm' });
        }
    };

    protected readonly onFocusOut = (event: FocusEvent): void => {
        if (!event.relatedTarget) {
            // Focus left the document (or went to the body); a following focusin updates it otherwise.
            setTimeout(() => this.updateFocusedSession(), 0);
        }
    };

    /** Maintains forgeTerminalFocus / forgeTerminalAltScreen from the DOM focus. */
    protected updateFocusedSession(): void {
        const active = this.shell.node.ownerDocument.activeElement;
        let sessionId: string | undefined;
        if (active instanceof HTMLElement && active.closest('.xterm')) {
            sessionId = active.closest<HTMLElement>(`.${TerminalDom.SESSION_CLASS}`)?.dataset.sessionId;
        }
        if (sessionId === this.focusedSession) {
            return;
        }
        this.focusedSession = sessionId;
        this.focusKey.set(sessionId !== undefined);
        this.altScreenListener.dispose();
        this.altScreenListener = Disposable.NULL;
        const term = sessionId !== undefined ? xtermOf(this.serviceRef().findWidget(sessionId)) : undefined;
        this.altScreenKey.set(term?.buffer.active.type === 'alternate');
        if (term) {
            const listener = term.buffer.onBufferChange(buffer => this.altScreenKey.set(buffer.type === 'alternate'));
            this.altScreenListener = Disposable.create(() => listener.dispose());
        }
    }

    // ---------------------------------------------------------------- visibility and measures

    protected onPanelShown(panel: TerminalPanelWidget): void {
        const now = performance.now();
        const pending = this.pendingShow;
        this.pendingShow = undefined;
        const mark = latestToggleMark();
        const start = measureStart(pending?.start, mark, now, this.lastConsumedMark, ToolWindowId.TERMINAL);
        if (mark) {
            this.lastConsumedMark = Math.max(this.lastConsumedMark, mark.startTime);
        }
        // A toggle (Alt+F12, Ctrl+`, stripe button) shows the panel with focus.
        const focus = pending ? pending.focus : start !== undefined;
        if (start !== undefined) {
            this.recentStart = { start, at: now };
        }
        this.dispatch({ type: 'shown' });
        const tabId = panel.currentTab?.id;
        if (tabId !== undefined) {
            this.serviceRef().clearBadge(tabId);
        }
        const focused = focus ? panel.focusActiveSession() : Promise.resolve();
        this.visibilityEmitter.fire(true);
        if (start !== undefined) {
            Promise.all([focused, this.shell.pendingUpdates]).then(() => afterPaint(() => {
                if (panel.isVisible) {
                    recordMeasure(ForgeMeasure.TerminalPanelOpen, start);
                }
            }), error => console.warn('Forge: terminal panel open not measured', error));
        }
    }

    protected onPanelHidden(): void {
        const now = performance.now();
        const pending = this.pendingHide;
        this.pendingHide = undefined;
        const mark = latestToggleMark();
        const start = measureStart(pending, mark, now, this.lastConsumedMark, ToolWindowId.TERMINAL);
        if (mark) {
            this.lastConsumedMark = Math.max(this.lastConsumedMark, mark.startTime);
        }
        this.dispatch({ type: 'hidden' });
        this.visibilityEmitter.fire(false);
        if (start !== undefined) {
            afterPaint(() => recordMeasure(ForgeMeasure.TerminalPanelHide, start));
        }
    }

    /** First show of a session's terminal: time until its prompt is in the buffer and painted. */
    protected measureFirstPrompt(widget: TerminalWidget): void {
        const now = performance.now();
        const start = this.recentStart && now - this.recentStart.at <= RECENT_START_MS ? this.recentStart.start : now;
        const deadline = now + FIRST_PROMPT_TIMEOUT_MS;
        const check = (): void => {
            if (widget.isDisposed || performance.now() > deadline) {
                return;
            }
            const buffer = widget.buffer;
            if (widget.isVisible && hasVisibleText(buffer.getLines(0, Math.min(buffer.length, FIRST_PROMPT_SCAN_LINES), true))) {
                afterPaint(() => recordMeasure(ForgeMeasure.TerminalFirstPrompt, start));
                return;
            }
            requestAnimationFrame(check);
        };
        check();
    }

    // ---------------------------------------------------------------- panel height per project

    /** Applies the project's stored height; while the bottom panel is collapsed it only sets the size to expand to. */
    protected syncHeight(): void {
        const height = this.serviceRef().panelHeight;
        if (height === undefined || height <= 0 || height === this.appliedHeight) {
            return;
        }
        if (this.shell.bottomPanel.isHidden) {
            this.appliedHeight = height;
            this.shell.resize(height, 'bottom');
        } else if (this.isVisible && !this.maximized) {
            this.appliedHeight = height;
            this.shell.resize(height, 'bottom');
        }
    }

    /** Stores the height after the user dragged the edge of the bottom panel. */
    protected watchBottomHandle(): void {
        const split = this.shell.bottomPanel.parent;
        if (!(split instanceof SplitPanel)) {
            return;
        }
        const win = this.shell.node.ownerDocument.defaultView ?? window;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof HTMLElement && target.parentElement === split.node && target.classList.contains('lm-SplitPanel-handle')) {
                win.addEventListener('pointerup', () => afterPaint(() => this.saveHeight()), { capture: true, once: true });
            }
        };
        split.node.addEventListener('pointerdown', onPointerDown, true);
        this.toDispose.push(Disposable.create(() => split.node.removeEventListener('pointerdown', onPointerDown, true)));
    }

    protected saveHeight(): void {
        if (!this.isVisible || this.maximized) {
            return;
        }
        const height = Math.round(this.shell.bottomPanel.node.offsetHeight);
        if (height <= 0) {
            return;
        }
        const service = this.serviceRef();
        if (service.panelHeight !== undefined && Math.abs(service.panelHeight - height) < 1) {
            return;
        }
        this.appliedHeight = height;
        service.panelHeight = height;
    }
}
