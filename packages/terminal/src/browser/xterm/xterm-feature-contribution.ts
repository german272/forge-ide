import type { IDisposable } from 'xterm';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { OS } from '@theia/core/lib/common/os';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { TerminalContribution, TerminalWidgetImpl } from '@theia/terminal/lib/browser/terminal-widget-impl';
import { ForgeTerminalCommands } from '@forge/core';
import { ForgeTerminalService } from '../terminal-service-api.js';
import { quoteShellPath, shellQuoteKind } from './shell-quote.js';
import {
    QueuedOscEvent, SHELL_INTEGRATION_OSC, TerminalFeatureColors, TerminalFeatureContext, TerminalFeatureHandle
} from './xterm-feature-api.js';

type FeaturesModule = typeof import('./terminal-features.js');

/** Queued OSC events above this many are dropped (the features module normally loads in a few ms). */
const MAX_QUEUED_EVENTS = 200;
const NOTIFICATION_TIMEOUT_MS = 2500;

interface Entry {
    features?: TerminalFeatureHandle;
    queue: QueuedOscEvent[];
    readonly disposables: IDisposable[];
}

/**
 * Attaches the in-terminal features to every terminal widget when it is created (Forge terminals and
 * plugin / task terminals alike, through Theia's TerminalContribution), and implements the commands
 * that act on the focused terminal. Nothing happens before the first terminal is created; the
 * feature implementation is loaded with it.
 */
@injectable()
export class XtermFeatureContribution implements TerminalContribution, CommandContribution {

    @inject(ForgeTerminalService) @optional() protected readonly service: ForgeTerminalService | undefined;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ClipboardService) protected readonly clipboard!: ClipboardService;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(ThemeService) protected readonly themes!: ThemeService;

    protected readonly entries = new Map<TerminalWidgetImpl, Entry>();
    protected lastFocused: TerminalWidgetImpl | undefined;
    protected featuresModule: Promise<FeaturesModule> | undefined;
    protected colorCache: TerminalFeatureColors | undefined;
    protected themeListener: IDisposable | undefined;

    onCreate(widget: TerminalWidgetImpl): void {
        const term = widget.getTerminal();
        guardWebglRenderer(widget);
        const entry: Entry = { queue: [], disposables: [] };
        this.entries.set(widget, entry);
        for (const ident of SHELL_INTEGRATION_OSC) {
            entry.disposables.push(term.parser.registerOscHandler(ident, data => {
                this.onOsc(widget, entry, ident, data);
                // Never claim the sequence: other handlers (e.g. Theia's command history) still see it.
                return false;
            }));
        }
        const onFocus = () => this.lastFocused = widget;
        widget.node.addEventListener('focusin', onFocus);
        entry.disposables.push({ dispose: () => widget.node.removeEventListener('focusin', onFocus) });
        widget.disposed.connect(() => this.detach(widget));

        this.loadFeatures().then(module => {
            if (this.entries.get(widget) !== entry) {
                return;
            }
            entry.features = module.createTerminalFeatures(widget, this.featureContext(widget));
            for (const event of entry.queue.splice(0)) {
                entry.features.handleOsc(event.ident, event.data, { marker: event.marker, col: event.col });
            }
        }, error => console.error('Forge terminal: cannot load terminal features', error));
    }

    /** Features of a terminal widget (undefined until loaded, or for an unknown widget). */
    featuresOf(widget: object): TerminalFeatureHandle | undefined {
        return widget instanceof TerminalWidgetImpl ? this.entries.get(widget)?.features : undefined;
    }

    protected onOsc(widget: TerminalWidgetImpl, entry: Entry, ident: number, data: string): void {
        if (entry.features) {
            entry.features.handleOsc(ident, data);
            return;
        }
        // Not loaded yet: remember where the cursor was, so marks land on the right rows later.
        const term = widget.getTerminal();
        const buffer = term.buffer.active;
        if (buffer.type !== 'normal' || entry.queue.length >= MAX_QUEUED_EVENTS) {
            return;
        }
        entry.queue.push({ ident, data, marker: term.registerMarker(0), col: buffer.cursorX });
    }

    protected detach(widget: TerminalWidgetImpl): void {
        const entry = this.entries.get(widget);
        if (!entry) {
            return;
        }
        this.entries.delete(widget);
        entry.features?.dispose();
        entry.queue.forEach(event => event.marker.dispose());
        entry.queue.length = 0;
        entry.disposables.forEach(disposable => disposable.dispose());
        if (this.lastFocused === widget) {
            this.lastFocused = undefined;
        }
    }

    protected loadFeatures(): Promise<FeaturesModule> {
        return this.featuresModule ??= import('./terminal-features.js');
    }

    protected featureContext(widget: TerminalWidgetImpl): TerminalFeatureContext {
        return {
            colors: () => this.colors(),
            quotePath: path => quoteShellPath(path, shellQuoteKind(this.shellOf(widget), OS.backend.isWindows))
        };
    }

    protected shellOf(widget: TerminalWidgetImpl): string | undefined {
        const sessionId = this.service?.sessionOfWidget(widget);
        // Other terminals (tasks, plugins) get the platform default quoting.
        return sessionId !== undefined ? this.service?.getSession(sessionId)?.profile : undefined;
    }

    /** Theme colours as strings for xterm's canvas (re-read after a theme change). */
    protected colors(): TerminalFeatureColors {
        if (!this.colorCache) {
            this.themeListener ??= this.themes.onDidColorThemeChange(() => this.colorCache = undefined);
            const style = getComputedStyle(document.documentElement);
            const read = (name: string) => style.getPropertyValue(name).trim() || undefined;
            this.colorCache = { success: read('--forge-success'), error: read('--forge-error') };
        }
        return this.colorCache;
    }

    // ------------------------------------------------------------------ commands

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand({ id: ForgeTerminalCommands.PREVIOUS_COMMAND, category: 'Terminal', label: 'Go to Previous Command' }, {
            isEnabled: () => this.targetWidget() !== undefined,
            execute: () => this.withFeatures(features => features.scrollToPreviousCommand())
        });
        commands.registerCommand({ id: ForgeTerminalCommands.NEXT_COMMAND, category: 'Terminal', label: 'Go to Next Command' }, {
            isEnabled: () => this.targetWidget() !== undefined,
            execute: () => this.withFeatures(features => features.scrollToNextCommand())
        });
        commands.registerCommand({ id: ForgeTerminalCommands.COPY_LAST_OUTPUT, category: 'Terminal', label: 'Copy Last Command Output' }, {
            isEnabled: () => this.targetWidget() !== undefined,
            execute: () => this.copyLastOutput()
        });
        commands.registerCommand({ id: ForgeTerminalCommands.FIND, category: 'Terminal', label: 'Find in Terminal' }, {
            isEnabled: () => this.targetWidget() !== undefined,
            execute: () => this.targetWidget()?.getSearchBox().show()
        });
    }

    protected withFeatures<T>(action: (features: TerminalFeatureHandle) => T): T | undefined {
        const widget = this.targetWidget();
        const features = widget && this.entries.get(widget)?.features;
        return features ? action(features) : undefined;
    }

    protected async copyLastOutput(): Promise<void> {
        const widget = this.targetWidget();
        const features = widget && this.entries.get(widget)?.features;
        const output = features?.lastCommandOutput();
        if (!output) {
            this.messages.info('No finished command to copy in this terminal.', { timeout: NOTIFICATION_TIMEOUT_MS });
            return;
        }
        await this.clipboard.writeText(output.text);
        const lines = output.text === '' ? 0 : output.text.split('\n').length;
        const what = output.command ? `"${truncate(output.command, 60)}"` : 'the last command';
        this.messages.info(`Copied the output of ${what}: ${lines} ${lines === 1 ? 'line' : 'lines'}.`, { timeout: NOTIFICATION_TIMEOUT_MS });
    }

    /**
     * Terminal the commands act on: the one with focus, else the last focused one, else the active
     * session of the Forge panel, else Theia's current terminal widget.
     */
    protected targetWidget(): TerminalWidgetImpl | undefined {
        const active = document.activeElement;
        if (active) {
            for (const widget of this.entries.keys()) {
                if (widget.node.contains(active)) {
                    return widget;
                }
            }
        }
        if (this.lastFocused && this.lastFocused.isVisible) {
            return this.lastFocused;
        }
        const service = this.service;
        const tab = service?.activeTabId !== undefined ? service.getTab(service.activeTabId) : undefined;
        const fromService = tab ? service?.findWidget(tab.activeSessionId) : undefined;
        if (fromService instanceof TerminalWidgetImpl && this.entries.has(fromService)) {
            return fromService;
        }
        const current = this.shell.currentWidget;
        if (current instanceof TerminalWidgetImpl && this.entries.has(current)) {
            return current;
        }
        return this.lastFocused;
    }
}

function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

interface WebglAddonLike {
    readonly onContextLoss: (listener: () => void) => IDisposable;
    dispose(): void;
}

let webgl2Available: boolean | undefined;

/** Probes WebGL2 once per window (the context is released right away). */
function isWebgl2Available(): boolean {
    if (webgl2Available === undefined) {
        try {
            const gl = document.createElement('canvas').getContext('webgl2');
            webgl2Available = !!gl;
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
            webgl2Available = false;
        }
    }
    return webgl2Available;
}

/**
 * Theia loads xterm's WebGL addon into every terminal and handles neither a missing WebGL2 (the
 * addon throws while the terminal opens) nor a lost GPU context (the terminal stops rendering).
 * Without WebGL2 the addon is removed before the terminal opens; on context loss it is disposed.
 * Either way xterm falls back to its DOM renderer (xterm-addon-canvas is not a dependency).
 */
function guardWebglRenderer(widget: TerminalWidgetImpl): void {
    const addon = (widget as unknown as { readonly webglAddon?: WebglAddonLike }).webglAddon;
    if (!addon || typeof addon.onContextLoss !== 'function') {
        return;
    }
    if (!widget.getTerminal().element && !isWebgl2Available()) {
        addon.dispose();
        return;
    }
    const listener = addon.onContextLoss(() => {
        listener.dispose();
        console.warn('Forge terminal: WebGL context lost, falling back to the DOM renderer');
        addon.dispose();
    });
}
