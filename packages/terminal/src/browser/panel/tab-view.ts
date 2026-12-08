import { PanelLayout, SplitPanel, Widget } from '@theia/core/lib/browser/widgets/widget';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { normalizeSizes, nodeAt, structureKey } from '../../common/split-layout.js';
import type { SplitNode } from '../../common/terminal-types.js';
import { TerminalDom } from '../terminal-service-api.js';

export interface SessionPaneHandlers {
    /** Mouse down or focus inside the pane: it becomes the tab's active session. */
    onActivate(sessionId: string): void;
    onRestart(sessionId: string): void;
    onReturnFromEditor(sessionId: string): void;
    onContextMenu(sessionId: string, event: MouseEvent): void;
}

export interface SessionPaneState {
    /** Restored session whose long-running command is not restarted yet: grey with "▶ Restart". */
    readonly stopped: boolean;
    readonly command?: string;
    /** The session's terminal is shown in an editor tab. */
    readonly movedToEditor: boolean;
    /** The tab's active session (highlighted when the tab is split). */
    readonly active: boolean;
}

const STOPPED_CLASS = 'forge-terminal-session-stopped';
const MOVED_CLASS = 'forge-terminal-session-moved';
const ACTIVE_CLASS = 'forge-terminal-session-active';

/**
 * One pane of a tab: `.forge-terminal-session[data-session-id]` hosting the session's Theia
 * TerminalWidget as a Lumino child. The terminal widget outlives the pane: `release()` (also done
 * on dispose) detaches it without disposing it.
 */
export class SessionPane extends Widget {

    protected terminal: TerminalWidget | undefined;
    protected overlay: HTMLDivElement | undefined;
    protected stateKey = '';

    constructor(readonly sessionId: string, protected readonly handlers: SessionPaneHandlers) {
        super();
        this.addClass(TerminalDom.SESSION_CLASS);
        this.node.dataset.sessionId = sessionId;
        this.layout = new PanelLayout();
        this.node.addEventListener('mousedown', () => this.handlers.onActivate(this.sessionId), true);
        this.node.addEventListener('focusin', () => this.handlers.onActivate(this.sessionId));
        this.node.addEventListener('contextmenu', event => {
            // The xterm has its own selection menu semantics; only the pane chrome opens ours.
            if (!(event.target instanceof Element) || !event.target.closest('.xterm')) {
                event.preventDefault();
                this.handlers.onContextMenu(this.sessionId, event);
            }
        });
    }

    get hostedTerminal(): TerminalWidget | undefined {
        const terminal = this.terminal;
        return terminal && !terminal.isDisposed && terminal.parent === this ? terminal : undefined;
    }

    host(widget: TerminalWidget): boolean {
        if (this.hostedTerminal === widget) {
            return false;
        }
        this.release();
        (this.layout as PanelLayout).addWidget(widget);
        this.terminal = widget;
        return true;
    }

    release(): TerminalWidget | undefined {
        const terminal = this.hostedTerminal;
        if (terminal) {
            terminal.parent = null;
        }
        this.terminal = undefined;
        return terminal;
    }

    setState(state: SessionPaneState): void {
        const key = `${state.stopped}|${state.command ?? ''}|${state.movedToEditor}|${state.active}`;
        if (key === this.stateKey) {
            return;
        }
        this.stateKey = key;
        this.toggleClass(ACTIVE_CLASS, state.active);
        this.toggleClass(STOPPED_CLASS, state.stopped && !state.movedToEditor);
        // While the terminal is in an editor tab, the editor host carries the session DOM contract.
        this.toggleClass(MOVED_CLASS, state.movedToEditor);
        this.toggleClass(TerminalDom.SESSION_CLASS, !state.movedToEditor);
        if (state.movedToEditor) {
            delete this.node.dataset.sessionId;
            this.node.dataset.movedSessionId = this.sessionId;
        } else {
            this.node.dataset.sessionId = this.sessionId;
            delete this.node.dataset.movedSessionId;
        }
        this.renderOverlay(state);
    }

    protected renderOverlay(state: SessionPaneState): void {
        if (!state.stopped && !state.movedToEditor) {
            this.overlay?.remove();
            this.overlay = undefined;
            return;
        }
        const overlay = this.overlay ?? document.createElement('div');
        overlay.className = 'forge-terminal-session-overlay';
        overlay.replaceChildren();
        if (state.movedToEditor) {
            overlay.append(text('span', 'forge-terminal-session-message', 'Opened in an editor tab'));
            overlay.append(button('forge-terminal-session-return', 'Return to Panel', () => this.handlers.onReturnFromEditor(this.sessionId)));
        } else {
            if (state.command) {
                overlay.append(text('code', 'forge-terminal-session-command', state.command));
            }
            const restart = button(TerminalDom.RESTART_CLASS, '▶ Restart', () => this.handlers.onRestart(this.sessionId));
            restart.dataset.sessionId = this.sessionId;
            overlay.append(restart);
        }
        if (!this.overlay) {
            this.overlay = overlay;
            this.node.appendChild(overlay);
        }
    }

    override dispose(): void {
        if (!this.isDisposed) {
            this.release();
        }
        super.dispose();
    }
}

function text(tag: 'span' | 'code', className: string, content: string): HTMLElement {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = content;
    return element;
}

function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = `forge-terminal-button ${className}`;
    element.textContent = label;
    element.addEventListener('mousedown', event => event.stopPropagation());
    element.addEventListener('click', event => {
        event.stopPropagation();
        onClick();
    });
    return element;
}

interface SplitEntry {
    readonly path: readonly number[];
    readonly panel: SplitPanel;
}

/**
 * The widgets of one tab: its split tree as nested Lumino SplitPanels with a SessionPane per leaf.
 * Rebuilt when the shape of the tree changes (`key`); size changes are applied in place.
 */
export class TabView {

    readonly key: string;
    readonly root: Widget;
    protected readonly splits: SplitEntry[] = [];
    protected readonly paneList: SessionPane[] = [];
    protected applying = false;

    constructor(
        readonly tabId: string,
        layout: SplitNode,
        paneOf: (sessionId: string) => SessionPane,
        protected readonly onSizes: (path: readonly number[], sizes: readonly number[]) => void
    ) {
        this.key = TabView.keyOf(tabId, layout);
        this.root = this.build(layout, [], paneOf);
    }

    static keyOf(tabId: string, layout: SplitNode): string {
        return `${tabId}:${structureKey(layout)}`;
    }

    get panes(): readonly SessionPane[] {
        return this.paneList;
    }

    protected build(node: SplitNode, path: readonly number[], paneOf: (sessionId: string) => SessionPane): Widget {
        if (node.kind === 'leaf') {
            const pane = paneOf(node.sessionId);
            this.paneList.push(pane);
            return pane;
        }
        const panel = new SplitPanel({ orientation: node.orientation, spacing: 1 });
        panel.addClass('forge-terminal-split');
        node.children.forEach((child, index) => panel.addWidget(this.build(child, [...path, index], paneOf)));
        panel.setRelativeSizes(normalizeSizes(node.sizes, node.children.length));
        panel.handleMoved.connect(() => {
            if (!this.applying) {
                this.onSizes(path, panel.relativeSizes());
            }
        });
        this.splits.push({ path, panel });
        return panel;
    }

    /** Applies sizes from the model (e.g. restored) when they differ from what is shown. */
    applySizes(layout: SplitNode): void {
        this.applying = true;
        try {
            for (const { path, panel } of this.splits) {
                const node = nodeAt(layout, path);
                if (!node || node.kind !== 'split') {
                    continue;
                }
                const wanted = normalizeSizes(node.sizes, node.children.length);
                const current = panel.relativeSizes();
                if (wanted.some((size, index) => Math.abs(size - (current[index] ?? 0)) > 0.001)) {
                    panel.setRelativeSizes(wanted);
                }
            }
        } finally {
            this.applying = false;
        }
    }

    /** Detaches the panes from the split panels (they and their terminals live on) and disposes the panels. */
    dispose(): void {
        if (this.root instanceof SplitPanel) {
            for (const pane of this.paneList) {
                if (!pane.isDisposed && this.splits.some(entry => entry.panel === pane.parent)) {
                    pane.parent = null;
                }
            }
            this.root.dispose();
        }
        // A single pane as the root is detached by the owner of the body it sits in.
    }
}
