import { inject, injectable } from '@theia/core/shared/inversify';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { CommandService } from '@theia/core/lib/common/command';
import { ToolWindowId } from '@forge/core';
import { isTerminalWidgetId } from '../common/tool-window-utils.js';
import { StripeZone } from '../common/tool-window-model.js';
import { ToolWindowContribution, ToolWindowDescriptor, ToolWindowRegistry } from './tool-window-registry.js';

/**
 * Theia widget ids of the views behind the built-in tool windows. Kept as strings so this package
 * does not depend on @theia/navigator, scm, outline-view, markers and terminal.
 */
export namespace TheiaViewIds {
    export const EXPLORER = 'explorer-view-container';
    export const SCM = 'scm-view-container';
    export const OUTLINE = 'outline-view';
    export const PROBLEMS = 'problems';
    export const TERMINAL_FACTORY = 'terminal';
    export const NEW_TERMINAL_COMMAND = 'terminal:new';
}

/**
 * Stage 1 tool windows. Git Log and Run are not registered yet: their widgets come with stages 5
 * and 3, and a button that opens nothing would only confuse. Those stages register them through
 * {@link ToolWindowContribution} and the buttons appear in the default zones.
 */
@injectable()
export class BuiltinToolWindows implements ToolWindowContribution {

    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(CommandService) protected readonly commands!: CommandService;

    registerToolWindows(registry: ToolWindowRegistry): void {
        registry.register(this.view(ToolWindowId.PROJECT, 'Project', 'project', 'leftTop', 10, TheiaViewIds.EXPLORER));
        registry.register(this.view(ToolWindowId.COMMIT, 'Commit', 'commit', 'leftTop', 20, TheiaViewIds.SCM));
        registry.register(this.view(ToolWindowId.STRUCTURE, 'Structure', 'structure', 'leftTop', 30, TheiaViewIds.OUTLINE));
        registry.register({
            id: ToolWindowId.TERMINAL,
            label: 'Terminal',
            iconClass: 'forge-icon forge-icon-terminal',
            defaultZone: 'leftBottom',
            order: 10,
            ownsWidget: isTerminalWidgetId,
            open: () => this.openTerminal()
        });
        registry.register(this.view(ToolWindowId.PROBLEMS, 'Problems', 'problems', 'leftBottom', 30, TheiaViewIds.PROBLEMS));
    }

    protected view(id: ToolWindowId, label: string, icon: string, defaultZone: StripeZone, order: number, widgetId: string): ToolWindowDescriptor {
        return {
            id,
            label,
            iconClass: `forge-icon forge-icon-${icon}`,
            defaultZone,
            order,
            ownsWidget: candidate => candidate === widgetId,
            open: () => this.widgetManager.getOrCreateWidget(widgetId)
        };
    }

    /** Opens the most recent terminal, or creates one: the Terminal window is never empty. */
    protected async openTerminal(): Promise<Widget | undefined> {
        const existing = this.terminals();
        if (existing.length > 0) {
            return existing[existing.length - 1];
        }
        await this.commands.executeCommand(TheiaViewIds.NEW_TERMINAL_COMMAND);
        const created = this.terminals();
        return created[created.length - 1];
    }

    protected terminals(): Widget[] {
        return this.widgetManager.getWidgets(TheiaViewIds.TERMINAL_FACTORY).filter(widget => !widget.isDisposed);
    }
}
