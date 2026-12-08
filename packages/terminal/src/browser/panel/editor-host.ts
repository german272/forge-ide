import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { BaseWidget, Message, PanelLayout } from '@theia/core/lib/browser/widgets/widget';
import type { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { TerminalDom } from '../terminal-service-api.js';
import { focusTerminal } from './terminal-focus.js';

export const EDITOR_HOST_ID_PREFIX = 'forge-terminal-editor-';

/**
 * An editor tab showing one terminal session moved out of the panel (Open in Editor). Closing the
 * tab does not kill the shell: the terminal goes back to its pane in the panel.
 */
export class TerminalEditorHost extends BaseWidget {

    protected terminal: TerminalWidget | undefined;
    protected readonly onDidCloseEmitter = new Emitter<void>();
    /** The tab was closed; the terminal widget is already released. */
    readonly onDidClose: Event<void> = this.onDidCloseEmitter.event;

    constructor(readonly sessionId: string, label: string) {
        super();
        this.id = EDITOR_HOST_ID_PREFIX + sessionId;
        this.addClass('forge-terminal-editor-host');
        this.addClass(TerminalDom.SESSION_CLASS);
        this.node.dataset.sessionId = sessionId;
        this.node.tabIndex = -1;
        this.title.iconClass = 'forge-icon forge-icon-terminal';
        this.title.closable = true;
        this.setLabel(label);
        this.layout = new PanelLayout();
        this.toDispose.push(this.onDidCloseEmitter);
    }

    setLabel(label: string): void {
        if (this.title.label !== label) {
            this.title.label = label;
            this.title.caption = `Terminal: ${label}`;
        }
    }

    get hostedTerminal(): TerminalWidget | undefined {
        const terminal = this.terminal;
        return terminal && !terminal.isDisposed && terminal.parent === this ? terminal : undefined;
    }

    host(widget: TerminalWidget): void {
        if (this.hostedTerminal === widget) {
            return;
        }
        this.release();
        (this.layout as PanelLayout).addWidget(widget);
        this.terminal = widget;
    }

    release(): TerminalWidget | undefined {
        const terminal = this.hostedTerminal;
        if (terminal) {
            terminal.parent = null;
        }
        this.terminal = undefined;
        return terminal;
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        const terminal = this.hostedTerminal;
        if (terminal) {
            focusTerminal(terminal);
        } else {
            this.node.focus();
        }
    }

    protected override onCloseRequest(msg: Message): void {
        this.release();
        this.onDidCloseEmitter.fire();
        super.onCloseRequest(msg);
        this.dispose();
    }

    override dispose(): void {
        if (!this.isDisposed) {
            this.release();
        }
        super.dispose();
    }
}

/** Sessions currently shown in editor tabs. */
@injectable()
export class TerminalEditorHosts {

    protected readonly hosts = new Map<string, TerminalEditorHost>();
    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    get(sessionId: string): TerminalEditorHost | undefined {
        const host = this.hosts.get(sessionId);
        return host && !host.isDisposed ? host : undefined;
    }

    has(sessionId: string): boolean {
        return !!this.get(sessionId);
    }

    all(): TerminalEditorHost[] {
        return Array.from(this.hosts.values()).filter(host => !host.isDisposed);
    }

    add(host: TerminalEditorHost): void {
        this.hosts.set(host.sessionId, host);
        host.onDidClose(() => this.delete(host.sessionId, host));
        host.disposed.connect(() => this.delete(host.sessionId, host));
        this.onDidChangeEmitter.fire();
    }

    protected delete(sessionId: string, host: TerminalEditorHost): void {
        if (this.hosts.get(sessionId) === host) {
            this.hosts.delete(sessionId);
            this.onDidChangeEmitter.fire();
        }
    }
}
