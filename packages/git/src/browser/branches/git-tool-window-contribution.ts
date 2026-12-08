import { inject, injectable, interfaces, named } from '@theia/core/shared/inversify';
import { WidgetFactory, WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { ContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { ToolWindowId } from '@forge/core';
import { ToolWindowContribution, ToolWindowRegistry } from '@forge/layout/lib/browser/tool-window-registry';
import { BranchesContainer, GIT_CONSOLE_TAB_ID, GIT_TOOL_WINDOW_WIDGET_ID, GitToolWindowTab, GitToolWindowTabView } from './branches-api.js';

/**
 * The Git tool window (bottom, Alt+9 = ToolWindowId.GIT_LOG). Its widget is a lazily loaded chunk,
 * created through the WidgetManager so Theia stores it in the layout and restores it.
 */
@injectable()
export class GitToolWindowContribution implements ToolWindowContribution, WidgetFactory {

    readonly id = GIT_TOOL_WINDOW_WIDGET_ID;

    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(BranchesContainer) protected readonly container!: interfaces.Container;
    @inject(ContributionProvider) @named(GitToolWindowTab)
    protected readonly tabs!: ContributionProvider<GitToolWindowTab>;

    registerToolWindows(registry: ToolWindowRegistry): void {
        registry.register({
            id: ToolWindowId.GIT_LOG,
            label: 'Git',
            iconClass: 'forge-icon forge-icon-git-log',
            defaultZone: 'leftBottom',
            order: 20,
            ownsWidget: widgetId => widgetId === GIT_TOOL_WINDOW_WIDGET_ID,
            open: (): Promise<Widget> => this.widgetManager.getOrCreateWidget(GIT_TOOL_WINDOW_WIDGET_ID)
        });
    }

    async createWidget(): Promise<Widget> {
        const { createGitToolWindow } = await import('./ui/git-tool-window.js');
        const tabs = [...this.tabs.getContributions()].sort((a, b) => a.order - b.order);
        return createGitToolWindow(tabs);
    }
}

/** «Console» tab: the git commands of the project's repositories and their output. */
@injectable()
export class GitConsoleTab implements GitToolWindowTab {

    readonly id = GIT_CONSOLE_TAB_ID;
    readonly label = 'Console';
    readonly order = 100;

    @inject(BranchesContainer) protected readonly container!: interfaces.Container;

    async create(): Promise<GitToolWindowTabView> {
        const { createConsoleView } = await import('./ui/console-view.js');
        return createConsoleView(this.container);
    }
}
