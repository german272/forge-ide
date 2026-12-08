import { inject, injectable } from '@theia/core/shared/inversify';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { ForgeTerminalCommands, ToolWindowId } from '@forge/core';
import { ToolWindowContribution, ToolWindowRegistry } from '@forge/layout/lib/browser/tool-window-registry';
import type { SplitOrientation } from '../../common/terminal-types.js';
import { TerminalDom } from '../terminal-service-api.js';
import { TerminalPanelControllerImpl } from './panel-controller.js';
import {
    LazyTerminalService, PANEL_PANE_CONTEXT_MENU, PANEL_TAB_CONTEXT_MENU, PanelCommandIds, TerminalPanelWidgetFactory
} from './panel-symbols.js';
import type { TerminalPanelWidget } from './terminal-panel-widget.js';

function stringArg(arg: unknown): string | undefined {
    return typeof arg === 'string' ? arg : undefined;
}

/**
 * Registers the panel as the Terminal tool window (replacing layout's stock one backed by Theia's
 * terminal widgets) and implements the panel commands: split, maximize, open in editor, Esc.
 */
@injectable()
export class TerminalPanelContribution implements ToolWindowContribution, CommandContribution, MenuContribution {

    @inject(LazyTerminalService) protected readonly serviceRef!: LazyTerminalService;
    @inject(TerminalPanelWidgetFactory) protected readonly panelFactory!: () => TerminalPanelWidget;
    @inject(TerminalPanelControllerImpl) protected readonly controller!: TerminalPanelControllerImpl;
    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;

    // ---------------------------------------------------------------- tool window

    registerToolWindows(registry: ToolWindowRegistry): void {
        registry.register({
            id: ToolWindowId.TERMINAL,
            label: 'Terminal',
            iconClass: 'forge-icon forge-icon-terminal',
            defaultZone: 'leftBottom',
            order: 10,
            ownsWidget: widgetId => widgetId === TerminalDom.PANEL_ID,
            // Through the WidgetManager so Theia stores the panel in the layout and restores it.
            open: (): Promise<Widget> => this.widgetManager.getOrCreateWidget<TerminalPanelWidget>(TerminalDom.PANEL_ID)
        }, { override: true });
    }

    // ---------------------------------------------------------------- commands

    /**
     * The session a command acts on: an explicit session id, the active session of an explicit
     * tab id, else the focused terminal, else the active session of the shown tab.
     */
    protected resolveSession(arg: unknown): string | undefined {
        const service = this.serviceRef();
        const id = stringArg(arg);
        if (id !== undefined) {
            if (service.getSession(id)) {
                return id;
            }
            const tab = service.getTab(id);
            if (tab) {
                return tab.activeSessionId;
            }
        }
        return this.controller.focusedSessionId ?? this.controller.activeSessionId;
    }

    protected async split(arg: unknown, orientation: SplitOrientation): Promise<void> {
        const sessionId = this.resolveSession(arg);
        if (sessionId === undefined) {
            return;
        }
        const service = this.serviceRef();
        const session = await service.splitSession(sessionId, orientation);
        service.setActiveSession(session.id);
        const tab = service.tabOf(session.id);
        if (tab) {
            await this.controller.show(tab.id, { focus: true });
        }
    }

    protected async toggleEditorTab(arg: unknown): Promise<void> {
        const sessionId = this.resolveSession(arg);
        if (sessionId === undefined) {
            return;
        }
        const panel = this.panelFactory();
        const wasInEditor = panel.isInEditor(sessionId);
        await panel.toggleEditorTab(sessionId);
        const tab = this.serviceRef().tabOf(sessionId);
        if (wasInEditor && tab) {
            await this.controller.show(tab.id, { focus: true });
        }
    }

    registerCommands(registry: CommandRegistry): void {
        const report = (what: string) => (error: unknown) => console.error(`Forge: could not ${what}`, error);
        registry.registerCommand({ id: ForgeTerminalCommands.SPLIT_RIGHT, category: 'Terminal', label: 'Split Right' }, {
            execute: (arg?: unknown) => this.split(arg, 'horizontal').catch(report('split the terminal')),
            isEnabled: (arg?: unknown) => this.resolveSession(arg) !== undefined
        });
        registry.registerCommand({ id: ForgeTerminalCommands.SPLIT_DOWN, category: 'Terminal', label: 'Split Down' }, {
            execute: (arg?: unknown) => this.split(arg, 'vertical').catch(report('split the terminal')),
            isEnabled: (arg?: unknown) => this.resolveSession(arg) !== undefined
        });
        registry.registerCommand({ id: ForgeTerminalCommands.TOGGLE_MAXIMIZED, category: 'Terminal', label: 'Maximize Terminal Panel' }, {
            execute: () => this.controller.toggleMaximized().catch(report('maximize the terminal panel'))
        });
        registry.registerCommand({ id: ForgeTerminalCommands.OPEN_IN_EDITOR, category: 'Terminal', label: 'Open Terminal in Editor' }, {
            execute: (arg?: unknown) => this.toggleEditorTab(arg).catch(report('move the terminal')),
            isEnabled: (arg?: unknown) => this.resolveSession(arg) !== undefined
        });
        registry.registerCommand({ id: ForgeTerminalCommands.ESCAPE_TO_EDITOR, label: 'Terminal: Focus Editor' }, {
            execute: () => this.controller.escapeToEditor(),
            // Disabled → the keybinding does not consume Esc, so it reaches the terminal application.
            isEnabled: () => this.controller.canEscapeToEditor()
        });
        registry.registerCommand({ id: ForgeTerminalCommands.HIDE_PANEL, category: 'Terminal', label: 'Hide Terminal Panel' }, {
            execute: () => this.controller.hideFromCommand().catch(report('hide the terminal panel')),
            isEnabled: () => this.controller.isVisible
        });

        registry.registerCommand({ id: PanelCommandIds.CLOSE_SESSION, label: 'Close Pane' }, {
            execute: (arg?: unknown) => {
                const sessionId = this.resolveSession(arg);
                if (sessionId !== undefined) {
                    this.serviceRef().closeSession(sessionId).catch(report('close the terminal pane'));
                }
            }
        });
        registry.registerCommand({ id: PanelCommandIds.RESTART_SESSION, label: 'Restart' }, {
            execute: (arg?: unknown) => {
                const sessionId = this.resolveSession(arg);
                if (sessionId !== undefined) {
                    this.serviceRef().restartSession(sessionId).catch(report('restart the terminal'));
                }
            }
        });
    }

    // ---------------------------------------------------------------- menus

    registerMenus(menus: MenuModelRegistry): void {
        const tab = (group: string, commandId: string, label: string, order: string) =>
            menus.registerMenuAction([...PANEL_TAB_CONTEXT_MENU, group], { commandId, label, order });
        tab('1_edit', ForgeTerminalCommands.RENAME, 'Rename…', '1');
        tab('2_run', ForgeTerminalCommands.RESTART, 'Restart', '1');
        tab('3_layout', ForgeTerminalCommands.SPLIT_RIGHT, 'Split Right', '1');
        tab('3_layout', ForgeTerminalCommands.SPLIT_DOWN, 'Split Down', '2');
        tab('3_layout', ForgeTerminalCommands.OPEN_IN_EDITOR, 'Open in Editor', '3');
        tab('4_close', ForgeTerminalCommands.CLOSE_OTHERS, 'Close Others', '1');
        tab('4_close', ForgeTerminalCommands.CLOSE, 'Close', '2');

        const pane = (group: string, commandId: string, label: string, order: string) =>
            menus.registerMenuAction([...PANEL_PANE_CONTEXT_MENU, group], { commandId, label, order });
        pane('1_layout', ForgeTerminalCommands.SPLIT_RIGHT, 'Split Right', '1');
        pane('1_layout', ForgeTerminalCommands.SPLIT_DOWN, 'Split Down', '2');
        pane('1_layout', ForgeTerminalCommands.OPEN_IN_EDITOR, 'Open in Editor', '3');
        pane('2_run', PanelCommandIds.RESTART_SESSION, 'Restart', '1');
        pane('3_close', PanelCommandIds.CLOSE_SESSION, 'Close Pane', '1');

    }
}
