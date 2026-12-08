import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ForgeApplicationShell } from '@forge/layout/lib/browser/forge-application-shell';
import { ForgeTerminalCommands } from '@forge/core';
import { TerminalStripActions, TerminalStripCommands } from './strip-actions.js';
import { TERMINAL_STRIP_CONTEXT_MENU, TerminalStripWidget } from './terminal-strip.js';

/** Mounts the strip in the status strip host and contributes its context menu. */
@injectable()
export class TerminalStripContribution implements FrontendApplicationContribution, CommandContribution, MenuContribution {

    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(TerminalStripWidget) protected readonly strip!: TerminalStripWidget;
    @inject(TerminalStripActions) protected readonly actions!: TerminalStripActions;

    onStart(): void {
        if (this.shell instanceof ForgeApplicationShell) {
            this.strip.attachToHost(this.shell.statusStripHost);
        } else {
            console.warn('Forge: ApplicationShell is not the Forge shell, the terminal strip is not shown');
        }
    }

    registerCommands(commands: CommandRegistry): void {
        const tabArg = (tabId: unknown): string | undefined => typeof tabId === 'string' ? tabId : undefined;
        commands.registerCommand(TerminalStripCommands.SPLIT_RIGHT, {
            execute: (tabId?: unknown) => this.withTab(tabArg(tabId), id => this.actions.split(id, 'horizontal'))
        });
        commands.registerCommand(TerminalStripCommands.SPLIT_DOWN, {
            execute: (tabId?: unknown) => this.withTab(tabArg(tabId), id => this.actions.split(id, 'vertical'))
        });
        commands.registerCommand(TerminalStripCommands.OPEN_IN_EDITOR, {
            execute: (tabId?: unknown) => this.withTab(tabArg(tabId), id => this.actions.openInEditor(id)),
            isVisible: () => this.actions.canOpenInEditor()
        });
    }

    protected withTab(tabId: string | undefined, action: (tabId: string) => Promise<void>): Promise<void> | undefined {
        return tabId ? action(tabId) : undefined;
    }

    registerMenus(menus: MenuModelRegistry): void {
        const edit = [...TERMINAL_STRIP_CONTEXT_MENU, '1_edit'];
        const layout = [...TERMINAL_STRIP_CONTEXT_MENU, '2_layout'];
        const close = [...TERMINAL_STRIP_CONTEXT_MENU, '3_close'];
        menus.registerMenuAction(edit, { commandId: ForgeTerminalCommands.RENAME, label: 'Rename…', order: '1' });
        menus.registerMenuAction(edit, { commandId: ForgeTerminalCommands.RESTART, label: 'Restart', order: '2' });
        menus.registerMenuAction(layout, { commandId: TerminalStripCommands.SPLIT_RIGHT.id, label: 'Split Right', order: '1' });
        menus.registerMenuAction(layout, { commandId: TerminalStripCommands.SPLIT_DOWN.id, label: 'Split Down', order: '2' });
        menus.registerMenuAction(layout, { commandId: TerminalStripCommands.OPEN_IN_EDITOR.id, label: 'Open in Editor', order: '3' });
        menus.registerMenuAction(close, { commandId: ForgeTerminalCommands.CLOSE, label: 'Close', order: '1' });
        menus.registerMenuAction(close, { commandId: ForgeTerminalCommands.CLOSE_OTHERS, label: 'Close Others', order: '2' });
    }
}
