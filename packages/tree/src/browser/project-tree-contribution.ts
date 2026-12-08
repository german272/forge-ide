import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { DiffUris } from '@theia/core/lib/browser/diff-uris';
import { open, OpenerService } from '@theia/core/lib/browser/opener-service';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { Emitter } from '@theia/core/lib/common/event';
import { MenuContribution, MenuModelRegistry, MenuPath } from '@theia/core/lib/common/menu';
import { isOSX, isWindows } from '@theia/core/lib/common/os';
import URI from '@theia/core/lib/common/uri';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { ToolWindowId } from '@forge/core';
import { ToolWindowContribution, ToolWindowRegistry } from '@forge/layout/lib/browser/tool-window-registry';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import { PROJECT_TREE_CONTEXT_MENU, PROJECT_TREE_WIDGET_ID, ProjectTreeWidget } from './project-tree-widget.js';

export namespace ProjectTreeCommands {
    const category = 'Project';
    export const COLLAPSE_ALL: Command = { id: 'forge.tree.collapseAll', category, label: 'Collapse All' };
    export const TOGGLE_AUTOSCROLL: Command = { id: 'forge.tree.toggleAutoscroll', category, label: 'Autoscroll from Source' };
    export const TOGGLE_COMPACT: Command = { id: 'forge.tree.toggleCompactMiddlePackages', category, label: 'Compact Middle Packages' };
    export const SELECT_OPENED_FILE: Command = { id: 'forge.tree.selectOpenedFile', category, label: 'Select Opened File' };
    export const OPTIONS: Command = { id: 'forge.tree.options', category, label: 'Options' };
    export const COMPARE_WITH: Command = { id: 'forge.tree.compareWith', category, label: 'Compare With…' };
    /** Reveals a URI (arg) in the tree and shows the Project tool window. */
    export const REVEAL: Command = { id: 'forge.tree.reveal', category, label: 'Reveal in Project' };
}

/**
 * Groups of the tree context menu. Stage 5 adds Git actions to {@link ProjectTreeMenus.GIT}:
 * `menus.registerSubmenu(ProjectTreeMenus.GIT_SUBMENU, 'Git')` and actions under it.
 */
export namespace ProjectTreeMenus {
    export const NEW: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '1_new'];
    export const NEW_SUBMENU: MenuPath = [...NEW, 'new'];
    export const CLIPBOARD: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '2_clipboard'];
    export const EDIT: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '3_edit'];
    export const OPEN: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '4_open'];
    export const COMPARE: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '5_compare'];
    export const GIT: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '6_git'];
    export const GIT_SUBMENU: MenuPath = [...GIT, 'git'];
    /** The toolbar "Options" menu. */
    export const OPTIONS: MenuPath = ['forge-project-tree-options'];
}

/** Theia command ids the context menu delegates to (they act on the SelectionService selection). */
namespace TheiaFileCommands {
    export const NEW_FILE = 'file.newFile';
    export const NEW_FOLDER = 'file.newFolder';
    export const RENAME = 'file.rename';
    export const DELETE = 'file.delete';
    export const COMPARE_SELECTED = 'file.compare';
    export const COPY_PATH = 'core.copy.path';
    export const COPY_RELATIVE_PATH = 'navigator.copyRelativeFilePath';
    /** @theia/navigator electron module: shell.showItemInFolder. */
    export const REVEAL_IN_OS = 'revealFileInOS';
    /** @theia/terminal: new terminal in the folder of the selection. */
    export const OPEN_IN_TERMINAL = 'terminal:context';
    /** Registered by @theia/plugin-ext-vscode for `vscode.commands.executeCommand('revealInExplorer', uri)`. */
    export const VSCODE_REVEAL_IN_EXPLORER = 'revealInExplorer';
}

const EXPLORER_VIEW_CONTAINER_ID = 'explorer-view-container';

/**
 * Wires the project tree into the IDE: the Project tool window (replacing the stock Explorer),
 * toolbar, options and context menus, commands.
 */
@injectable()
export class ProjectTreeContribution implements ToolWindowContribution, CommandContribution, MenuContribution,
    TabBarToolbarContribution, FrontendApplicationContribution {

    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;
    @inject(CommandRegistry) protected readonly commandRegistry!: CommandRegistry;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer!: ContextMenuRenderer;
    @inject(FileDialogService) protected readonly fileDialogService!: FileDialogService;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(OpenerService) protected readonly openerService!: OpenerService;

    protected readonly onDidChangeToolbarEmitter = new Emitter<void>();

    // ---------------------------------------------------------------- tool window

    registerToolWindows(registry: ToolWindowRegistry): void {
        registry.register({
            id: ToolWindowId.PROJECT,
            label: 'Project',
            iconClass: 'forge-icon forge-icon-project',
            defaultZone: 'leftTop',
            order: 10,
            ownsWidget: widgetId => widgetId === PROJECT_TREE_WIDGET_ID,
            open: () => this.tree()
        }, { override: true });
    }

    protected async tree(): Promise<ProjectTreeWidget> {
        const widget = await this.widgetManager.getOrCreateWidget<ProjectTreeWidget>(PROJECT_TREE_WIDGET_ID);
        if (!widget.isDisposed && !this.watched.has(widget)) {
            this.watched.add(widget);
            widget.onDidChangeOptions(() => this.onDidChangeToolbarEmitter.fire());
        }
        return widget;
    }

    protected readonly watched = new WeakSet<ProjectTreeWidget>();

    protected existingTree(): ProjectTreeWidget | undefined {
        const widget = this.widgetManager.tryGetWidget<ProjectTreeWidget>(PROJECT_TREE_WIDGET_ID);
        return widget instanceof ProjectTreeWidget ? widget : undefined;
    }

    // ---------------------------------------------------------------- application

    onStart(): void {
        // Plugins call `revealInExplorer`; Theia's handler only knows the stock navigator.
        if (this.commandRegistry.getCommand(TheiaFileCommands.VSCODE_REVEAL_IN_EXPLORER)) {
            this.commandRegistry.unregisterCommand(TheiaFileCommands.VSCODE_REVEAL_IN_EXPLORER);
        }
        this.commandRegistry.registerCommand({ id: TheiaFileCommands.VSCODE_REVEAL_IN_EXPLORER }, {
            execute: (resource?: unknown) => this.commandRegistry.executeCommand(ProjectTreeCommands.REVEAL.id, resource)
        });
    }

    onDidInitializeLayout(): void {
        // A layout stored before the tree existed may still contain the stock Explorer.
        for (const area of ['left', 'right', 'bottom'] as const) {
            for (const widget of this.shell.getWidgets(area)) {
                if (widget.id === EXPLORER_VIEW_CONTAINER_ID) {
                    widget.close();
                }
            }
        }
    }

    // ---------------------------------------------------------------- commands

    registerCommands(registry: CommandRegistry): void {
        // Toolbar items get the widget of the header as argument (hide them for other views);
        // menus and the command palette pass no widget.
        const isTree = (arg?: unknown) => !(arg instanceof Widget) || arg instanceof ProjectTreeWidget;
        registry.registerCommand(ProjectTreeCommands.COLLAPSE_ALL, {
            execute: async () => (await this.tree()).collapseAll(),
            isVisible: isTree
        });
        registry.registerCommand(ProjectTreeCommands.TOGGLE_AUTOSCROLL, {
            execute: async () => {
                const tree = await this.tree();
                tree.autoscroll = !tree.autoscroll;
            },
            isToggled: () => !!this.existingTree()?.autoscroll,
            isVisible: isTree
        });
        registry.registerCommand(ProjectTreeCommands.TOGGLE_COMPACT, {
            execute: async () => {
                const tree = await this.tree();
                tree.compact = !tree.compact;
            },
            isToggled: () => this.existingTree()?.compact ?? true
        });
        registry.registerCommand(ProjectTreeCommands.SELECT_OPENED_FILE, {
            execute: async () => (await this.tree()).selectOpenedFile()
        });
        registry.registerCommand(ProjectTreeCommands.OPTIONS, {
            execute: async () => this.showOptions(await this.tree()),
            isVisible: isTree
        });
        registry.registerCommand(ProjectTreeCommands.REVEAL, {
            execute: async (resource?: unknown) => {
                const uri = this.toUri(resource);
                if (uri) {
                    const tree = await this.tree();
                    await this.toolWindows.show(ToolWindowId.PROJECT, false);
                    await tree.revealUri(uri, { select: true, center: true });
                }
            }
        });
        registry.registerCommand(ProjectTreeCommands.COMPARE_WITH, {
            execute: () => this.compareWith(),
            isEnabled: () => this.selectedFile() !== undefined,
            isVisible: () => this.selectedFile() !== undefined
        });
    }

    /** Accepts Theia URIs, vscode-uri URIs (from plugins) and strings. */
    protected toUri(resource: unknown): URI | undefined {
        if (resource instanceof URI) {
            return resource;
        }
        if (typeof resource === 'string') {
            return new URI(resource);
        }
        if (typeof resource === 'object' && resource !== null && 'scheme' in resource && 'path' in resource) {
            return new URI(String(resource));
        }
        return undefined;
    }

    protected selectedFile(): URI | undefined {
        const tree = this.existingTree();
        const uris = tree?.selectedUris() ?? [];
        return uris.length === 1 && tree && !uris[0].isEqual(tree.root ?? new URI()) ? uris[0] : undefined;
    }

    /** JetBrains "Compare With…": pick another file, open a diff editor. */
    protected async compareWith(): Promise<void> {
        const left = this.selectedFile();
        if (!left) {
            return;
        }
        const folder = await this.fileService.resolve(left.parent).catch(() => undefined);
        const right = await this.fileDialogService.showOpenDialog({ title: `Compare ${left.path.base} With`, canSelectFiles: true, canSelectFolders: false }, folder);
        if (right) {
            await open(this.openerService, DiffUris.encode(left, right, `${left.path.base} ↔ ${right.path.base}`));
        }
    }

    protected showOptions(tree: ProjectTreeWidget): void {
        // Anchored under the right end of the tool window header.
        const rect = tree.node.getBoundingClientRect();
        this.contextMenuRenderer.render({ menuPath: ProjectTreeMenus.OPTIONS, anchor: { x: rect.right - 8, y: rect.top }, context: tree.node });
    }

    // ---------------------------------------------------------------- menus

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerSubmenu(ProjectTreeMenus.NEW_SUBMENU, 'New');
        menus.registerMenuAction(ProjectTreeMenus.NEW_SUBMENU, { commandId: TheiaFileCommands.NEW_FILE, label: 'File', order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.NEW_SUBMENU, { commandId: TheiaFileCommands.NEW_FOLDER, label: 'Directory', order: '2' });

        menus.registerMenuAction(ProjectTreeMenus.CLIPBOARD, { commandId: TheiaFileCommands.COPY_PATH, label: 'Copy Path', order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.CLIPBOARD, { commandId: TheiaFileCommands.COPY_RELATIVE_PATH, label: 'Copy Path From Content Root', order: '2' });

        menus.registerMenuAction(ProjectTreeMenus.EDIT, { commandId: TheiaFileCommands.RENAME, label: 'Rename…', order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.EDIT, { commandId: TheiaFileCommands.DELETE, label: 'Delete…', order: '2' });

        const revealLabel = isOSX ? 'Reveal in Finder' : isWindows ? 'Show in Explorer' : 'Open Containing Folder';
        menus.registerMenuAction(ProjectTreeMenus.OPEN, { commandId: TheiaFileCommands.REVEAL_IN_OS, label: revealLabel, order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.OPEN, { commandId: TheiaFileCommands.OPEN_IN_TERMINAL, label: 'Open in Terminal', order: '2' });

        menus.registerMenuAction(ProjectTreeMenus.COMPARE, { commandId: ProjectTreeCommands.COMPARE_WITH.id, label: 'Compare With…', order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.COMPARE, { commandId: TheiaFileCommands.COMPARE_SELECTED, label: 'Compare Selected Files', order: '2' });

        menus.registerMenuAction(ProjectTreeMenus.OPTIONS, { commandId: ProjectTreeCommands.TOGGLE_COMPACT.id, label: 'Compact Middle Packages', order: '1' });
        menus.registerMenuAction(ProjectTreeMenus.OPTIONS, { commandId: ProjectTreeCommands.TOGGLE_AUTOSCROLL.id, label: 'Autoscroll from Source', order: '2' });
        menus.registerMenuAction(ProjectTreeMenus.OPTIONS, { commandId: ProjectTreeCommands.SELECT_OPENED_FILE.id, label: 'Select Opened File', order: '3' });
        menus.registerMenuAction(ProjectTreeMenus.OPTIONS, { commandId: ProjectTreeCommands.COLLAPSE_ALL.id, label: 'Collapse All', order: '4' });
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        const onDidChange = this.onDidChangeToolbarEmitter.event;
        registry.registerItem({
            id: ProjectTreeCommands.TOGGLE_AUTOSCROLL.id,
            command: ProjectTreeCommands.TOGGLE_AUTOSCROLL.id,
            icon: 'forge-icon forge-tree-icon-autoscroll',
            tooltip: 'Autoscroll from Source',
            priority: 0,
            onDidChange
        });
        registry.registerItem({
            id: ProjectTreeCommands.COLLAPSE_ALL.id,
            command: ProjectTreeCommands.COLLAPSE_ALL.id,
            icon: 'forge-icon forge-tree-icon-collapse-all',
            tooltip: 'Collapse All',
            priority: 1
        });
        registry.registerItem({
            id: ProjectTreeCommands.OPTIONS.id,
            command: ProjectTreeCommands.OPTIONS.id,
            icon: 'forge-icon forge-icon-more',
            tooltip: 'Options',
            priority: 2
        });
    }
}
