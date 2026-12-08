import { inject, injectable } from '@theia/core/shared/inversify';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { OpenerService } from '@theia/core/lib/browser/opener-service';
import { OpenViewArguments } from '@theia/core/lib/browser/shell/view-contribution';
import { Navigatable } from '@theia/core/lib/browser/navigatable-types';
import URI from '@theia/core/lib/common/uri';
import { FileNavigatorContribution } from '@theia/navigator/lib/browser/navigator-contribution';
import { FileNavigatorWidget } from '@theia/navigator/lib/browser/navigator-widget';
import { FileNavigatorFilter } from '@theia/navigator/lib/browser/navigator-filter';
import { FileNavigatorPreferences } from '@theia/navigator/lib/common/navigator-preferences';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspacePreferences } from '@theia/workspace/lib/common/workspace-preferences';
import { ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import { PROJECT_TREE_WIDGET_ID, ProjectTreeWidget } from './project-tree-widget.js';

/**
 * Takes the stock Explorer out without patching Theia: @theia/navigator stays installed (plugin-ext,
 * search-in-workspace, timeline and others import it), but its view contribution is rebound to
 * this subclass, which
 * - never opens the Explorer view container (no initial layout, no stripe button);
 * - routes "open/toggle/reveal in Explorer" (Ctrl+Shift+E, View menu, plugins' `workbench.view.explorer`)
 *   to the Project tool window;
 * - sets `filesExplorerFocus` / `explorerViewletFocus` while the project tree is focused, so the
 *   existing keybindings work in it: Shift+F6 / F2 rename, Cmd+Backspace / Del delete.
 */
@injectable()
export class ForgeFileNavigatorContribution extends FileNavigatorContribution {

    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;

    constructor(
        @inject(FileNavigatorPreferences) fileNavigatorPreferences: FileNavigatorPreferences,
        @inject(OpenerService) openerService: OpenerService,
        @inject(FileNavigatorFilter) fileNavigatorFilter: FileNavigatorFilter,
        @inject(WorkspaceService) workspaceService: WorkspaceService,
        @inject(WorkspacePreferences) workspacePreferences: WorkspacePreferences
    ) {
        super(fileNavigatorPreferences, openerService, fileNavigatorFilter, workspaceService, workspacePreferences);
    }

    protected override async doInit(): Promise<void> {
        const updateFocusContextKeys = () => {
            const focused = this.shell.activeWidget instanceof ProjectTreeWidget;
            this.contextKeyService.explorerViewletFocus.set(focused);
            this.contextKeyService.filesExplorerFocus.set(focused);
        };
        updateFocusContextKeys();
        this.shell.onDidChangeActiveWidget(updateFocusContextKeys);
    }

    override async initializeLayout(): Promise<void> {
        // The Forge layout opens the Project tool window on a fresh profile.
    }

    protected async projectTree(): Promise<ProjectTreeWidget> {
        return this.widgetManager.getOrCreateWidget<ProjectTreeWidget>(PROJECT_TREE_WIDGET_ID);
    }

    /**
     * Shows the Project tool window. The return type is fixed by the base class: callers that need
     * a FileNavigatorWidget get a detached one that is never added to the shell.
     */
    override async openView(args?: Partial<OpenViewArguments>): Promise<FileNavigatorWidget> {
        await this.toolWindows.show(ToolWindowId.PROJECT, !!args?.activate);
        return this.widget;
    }

    override async closeView(): Promise<FileNavigatorWidget | undefined> {
        await this.toolWindows.hide(ToolWindowId.PROJECT);
        return undefined;
    }

    override async toggleView(): Promise<FileNavigatorWidget> {
        this.toolWindows.toggle(ToolWindowId.PROJECT, 'command');
        return this.widget;
    }

    override async selectFileNode(uri?: URI): Promise<boolean> {
        if (!uri) {
            return false;
        }
        const tree = await this.projectTree();
        await this.toolWindows.show(ToolWindowId.PROJECT, false);
        return tree.revealUri(uri, { select: true, center: true });
    }

    override async selectWidgetFileNode(widget: Widget | undefined): Promise<boolean> {
        return Navigatable.is(widget) ? this.selectFileNode(widget.getResourceUri()) : false;
    }

    protected override onCurrentWidgetChangedHandler(): void {
        // Autoscroll from source is the project tree's own toggle.
    }

    override async collapseFileNavigatorTree(): Promise<void> {
        (await this.projectTree()).collapseAll();
    }

    override async refreshWorkspace(): Promise<void> {
        await (await this.projectTree()).reload();
    }
}
