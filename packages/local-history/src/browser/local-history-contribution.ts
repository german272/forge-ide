import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { SingleTextInputDialog } from '@theia/core/lib/browser/dialogs';
import { NavigatableWidget } from '@theia/core/lib/browser/navigatable-types';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { SHELL_TABBAR_CONTEXT_MENU } from '@theia/core/lib/browser/shell/tab-bars';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry, MenuPath } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { SelectionService } from '@theia/core/lib/common/selection-service';
import { UriSelection } from '@theia/core/lib/common/selection';
import URI from '@theia/core/lib/common/uri';
import { EDITOR_CONTEXT_MENU } from '@theia/editor/lib/browser/editor-menu';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ForgeLocalHistoryCommands } from '@forge/core';
import { isUnderRoot } from '../common/history-model.js';
import { LocalHistoryContainer, LocalHistoryServerProvider, LocalHistoryUi } from './local-history-api.js';

/** «Show History» of the file selected in the Project tree (its context menu passes no arguments). */
export const SHOW_SELECTED_HISTORY = 'forge.localHistory.showSelected';

/** The Project tree's context menu (packages/tree, PROJECT_TREE_CONTEXT_MENU; no package dependency). */
const PROJECT_TREE_CONTEXT_MENU: MenuPath = ['forge-project-tree-context-menu'];

export namespace LocalHistoryMenus {
    export const EDITOR_SUBMENU: MenuPath = [...EDITOR_CONTEXT_MENU, '4_forge_local_history', 'forge-local-history'];
    export const TREE_SUBMENU: MenuPath = [...PROJECT_TREE_CONTEXT_MENU, '7_local_history', 'forge-local-history'];
    export const TAB: MenuPath = [...SHELL_TABBAR_CONTEXT_MENU, '8_forge_local_history'];
}

/**
 * The startup part of Local History: commands, menu items and the lazy loader of the history view
 * (ui/local-history-ui.ts with its CSS is a separate chunk loaded on the first Show History).
 */
@injectable()
export class LocalHistoryContribution implements CommandContribution, MenuContribution {

    @inject(LocalHistoryContainer) protected readonly container!: interfaces.Container;
    @inject(LocalHistoryServerProvider) protected readonly server!: LocalHistoryServerProvider;
    @inject(EditorManager) protected readonly editorManager!: EditorManager;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(SelectionService) protected readonly selectionService!: SelectionService;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(MessageService) protected readonly messages!: MessageService;

    protected ui: Promise<LocalHistoryUi> | undefined;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand({ id: ForgeLocalHistoryCommands.SHOW_HISTORY, label: 'Show History', category: 'Local History' }, {
            execute: (arg?: unknown) => {
                const uri = this.targetOf(arg);
                return uri ? this.showHistory(uri) : this.messages.info('Local History: open a file first.');
            },
            isEnabled: (arg?: unknown) => arg !== undefined || !!this.currentEditorUri()
        });
        registry.registerCommand({ id: SHOW_SELECTED_HISTORY }, {
            execute: () => {
                const uri = this.selectedFileUri();
                return uri ? this.showHistory(uri) : undefined;
            },
            isEnabled: () => !!this.selectedFileUri(),
            isVisible: () => !!this.selectedFileUri()
        });
        registry.registerCommand({ id: ForgeLocalHistoryCommands.PUT_LABEL, label: 'Put Label…', category: 'Local History' }, {
            execute: () => this.putLabel(),
            isEnabled: () => this.workspaceService.tryGetRoots().length > 0
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerSubmenu(LocalHistoryMenus.EDITOR_SUBMENU, 'Local History');
        menus.registerMenuAction(LocalHistoryMenus.EDITOR_SUBMENU, { commandId: ForgeLocalHistoryCommands.SHOW_HISTORY, label: 'Show History', order: '1' });
        menus.registerMenuAction(LocalHistoryMenus.EDITOR_SUBMENU, { commandId: ForgeLocalHistoryCommands.PUT_LABEL, label: 'Put Label…', order: '2' });
        menus.registerSubmenu(LocalHistoryMenus.TREE_SUBMENU, 'Local History');
        menus.registerMenuAction(LocalHistoryMenus.TREE_SUBMENU, { commandId: SHOW_SELECTED_HISTORY, label: 'Show History', order: '1' });
        menus.registerMenuAction(LocalHistoryMenus.TREE_SUBMENU, { commandId: ForgeLocalHistoryCommands.PUT_LABEL, label: 'Put Label…', order: '2' });
        menus.registerMenuAction(LocalHistoryMenus.TAB, { commandId: ForgeLocalHistoryCommands.SHOW_HISTORY, label: 'Local History: Show History' });
    }

    async showHistory(uri: URI): Promise<void> {
        const ui = await this.loadUi();
        await ui.open(uri.path.fsPath());
    }

    /** The command argument: a URI (string or object), an editor tab (its context menu passes the event), or the current editor. */
    protected targetOf(arg: unknown): URI | undefined {
        if (typeof arg === 'string' && arg) {
            return arg.startsWith('/') ? URI.fromFilePath(arg) : new URI(arg);
        }
        if (arg instanceof URI) {
            return arg;
        }
        if (arg instanceof Event) {
            const uri = NavigatableWidget.getUri(this.shell.findTargetedWidget(arg));
            return uri?.scheme === 'file' ? uri : undefined;
        }
        return this.currentEditorUri();
    }

    protected currentEditorUri(): URI | undefined {
        const uri = this.editorManager.currentEditor?.getResourceUri();
        return uri?.scheme === 'file' ? uri : undefined;
    }

    protected selectedFileUri(): URI | undefined {
        const uri = UriSelection.getUri(this.selectionService.selection);
        return uri?.scheme === 'file' ? uri : undefined;
    }

    protected async putLabel(): Promise<void> {
        const roots = this.workspaceService.tryGetRoots().map(root => root.resource.path.fsPath());
        if (roots.length === 0) {
            return;
        }
        const dialog = new SingleTextInputDialog({
            title: 'Put Label',
            confirmButtonLabel: 'OK',
            placeholder: 'Label name',
            validate: value => (value.trim() ? '' : 'Enter a label name')
        });
        dialog.addClass('forge-local-history-label-dialog');
        const label = (await dialog.open())?.trim();
        if (!label) {
            return;
        }
        // The open files keep their content at the label (the others resolve to their latest revision).
        const open = this.editorManager.all
            .map(widget => widget.getResourceUri())
            .filter((uri): uri is URI => uri?.scheme === 'file')
            .map(uri => uri.path.fsPath());
        try {
            for (const root of roots) {
                await this.server().putLabel(root, label, open.filter(path => isUnderRoot(path, root)));
            }
        } catch (error) {
            this.messages.error(`Local History: could not put the label: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    protected loadUi(): Promise<LocalHistoryUi> {
        if (!this.ui) {
            const loading = import('./ui/local-history-ui.js').then(module => module.createLocalHistoryUi(this.container));
            loading.catch(error => {
                console.error('Forge: could not load the Local History view', error);
                this.ui = undefined;
            });
            this.ui = loading;
        }
        return this.ui;
    }
}
