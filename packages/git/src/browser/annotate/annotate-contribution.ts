import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { SHELL_TABBAR_CONTEXT_MENU } from '@theia/core/lib/browser/shell/tab-bars';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { SelectionService } from '@theia/core/lib/common/selection-service';
import { UriSelection } from '@theia/core/lib/common/selection';
import URI from '@theia/core/lib/common/uri';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { EDITOR_CONTEXT_MENU } from '@theia/editor/lib/browser/editor-menu';
import { EDITOR_LINENUMBER_CONTEXT_MENU } from '@theia/editor/lib/browser/editor-linenumber-contribution';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeGitCommands, ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import type { GitRepository } from '../../common/git-protocol.js';
import type { GitToolWindowApi, GitToolWindowTab, GitToolWindowTabView } from '../branches/branches-api.js';
import { revisionQueryOf, revisionUri } from '../diff/git-revision-uri.js';
import { GitRepositories, GitShowInLogArgs, GitToolWindowTabs } from '../git-frontend-api.js';
import { AnnotateContainer, AnnotateUi, FILE_HISTORY_CONTEXT_MENU, FileHistoryCommands, FileHistoryState, FileHistoryTarget } from './annotate-api.js';
import { FileHistoryEntryArgs, historyDiffArgs } from './annotate-model.js';

const CATEGORY = 'Git';
const EDITOR_GIT_GROUP = [...EDITOR_CONTEXT_MENU, '7_forge_git'];
const LINE_NUMBER_GIT_GROUP = [...EDITOR_LINENUMBER_CONTEXT_MENU, '1_forge_git'];
const TAB_GIT_GROUP = [...SHELL_TABBAR_CONTEXT_MENU, '7_forge_git'];

interface EditorTarget {
    readonly widget: EditorWidget;
    readonly repository: GitRepository;
    readonly path: string;
}

function hasSelectTab(widget: unknown): widget is GitToolWindowApi {
    return typeof widget === 'object' && widget !== null && typeof (widget as Partial<GitToolWindowApi>).selectTab === 'function';
}

function isEntryArgs(arg: unknown): arg is FileHistoryEntryArgs {
    if (typeof arg !== 'object' || arg === null) {
        return false;
    }
    const record = arg as Partial<Record<keyof FileHistoryEntryArgs, unknown>>;
    return typeof record.repo === 'string' && typeof record.oid === 'string' && typeof record.path === 'string';
}

/**
 * Startup part of the annotate module: TOGGLE_ANNOTATE and SHOW_FILE_HISTORY, the History tab commands,
 * menus. The annotation gutter and the History view load with a dynamic import on first use.
 */
@injectable()
export class AnnotateContribution implements CommandContribution, MenuContribution {

    @inject(AnnotateContainer) protected readonly container!: interfaces.Container;
    @inject(EditorManager) protected readonly editorManager!: EditorManager;
    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;
    @inject(SelectionService) protected readonly selectionService!: SelectionService;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(FileHistoryState) protected readonly historyState!: FileHistoryState;

    protected ui: Promise<AnnotateUi> | undefined;
    protected loadedUi: AnnotateUi | undefined;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.TOGGLE_ANNOTATE, category: CATEGORY, label: 'Annotate with Git Blame' }), {
            execute: () => this.toggleAnnotate(),
            isEnabled: () => !!this.currentEditorTarget(),
            isVisible: () => !!this.currentEditorTarget(),
            isToggled: () => {
                const target = this.currentEditorTarget();
                return !!target && !!this.loadedUi?.isActive(target.widget);
            }
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_FILE_HISTORY, category: CATEGORY, label: 'Show History for File' }), {
            execute: (arg?: unknown) => this.showFileHistory(arg),
            isEnabled: (arg?: unknown) => !!this.historyTargetOf(arg),
            isVisible: (arg?: unknown) => !!this.historyTargetOf(arg)
        });

        const entryOf = (arg: unknown): FileHistoryEntryArgs | undefined => isEntryArgs(arg) ? arg : this.historyState.selection;
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: FileHistoryCommands.SHOW_DIFF, category: CATEGORY, label: 'Show Diff for Selected Revision' }), {
            execute: (arg?: unknown) => {
                const entry = entryOf(arg);
                return entry ? registry.executeCommand(ForgeGitCommands.OPEN_DIFF, historyDiffArgs(entry)) : undefined;
            },
            isEnabled: (arg?: unknown) => !!entryOf(arg)
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: FileHistoryCommands.SHOW_IN_LOG, category: CATEGORY, label: 'Show Selected Revision in Git Log' }), {
            execute: (arg?: unknown) => {
                const entry = entryOf(arg);
                const args: GitShowInLogArgs | undefined = entry && { repo: entry.repo, oid: entry.oid };
                return args ? registry.executeCommand(ForgeGitCommands.SHOW_LOG, args) : undefined;
            },
            isEnabled: (arg?: unknown) => !!entryOf(arg)
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: FileHistoryCommands.OPEN_REVISION, category: CATEGORY, label: 'Open Repository Version' }), {
            execute: async (arg?: unknown) => {
                const entry = entryOf(arg);
                if (entry) {
                    await this.editorManager.open(revisionUri({ repo: entry.repo, path: entry.path, ref: entry.oid }), { mode: 'activate' });
                }
            },
            isEnabled: (arg?: unknown) => !!entryOf(arg)
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(EDITOR_GIT_GROUP, { commandId: ForgeGitCommands.TOGGLE_ANNOTATE, label: 'Annotate with Git Blame', order: '1' });
        menus.registerMenuAction(EDITOR_GIT_GROUP, { commandId: ForgeGitCommands.SHOW_FILE_HISTORY, label: 'Show History for File', order: '2' });
        menus.registerMenuAction(LINE_NUMBER_GIT_GROUP, { commandId: ForgeGitCommands.TOGGLE_ANNOTATE, label: 'Annotate with Git Blame', order: '1' });
        menus.registerMenuAction(TAB_GIT_GROUP, { commandId: ForgeGitCommands.SHOW_FILE_HISTORY, label: 'Show History for File', order: '1' });

        menus.registerMenuAction(FILE_HISTORY_CONTEXT_MENU, { commandId: FileHistoryCommands.SHOW_DIFF, label: 'Show Diff', order: '1' });
        menus.registerMenuAction(FILE_HISTORY_CONTEXT_MENU, { commandId: FileHistoryCommands.SHOW_IN_LOG, label: 'Show in Git Log', order: '2' });
        menus.registerMenuAction(FILE_HISTORY_CONTEXT_MENU, { commandId: FileHistoryCommands.OPEN_REVISION, label: 'Open Repository Version', order: '3' });
    }

    // -----------------------------------------------------------------------------------------------------
    // Annotate

    /** The current editor when it is a normal editor of a file inside a repository. */
    protected currentEditorTarget(): EditorTarget | undefined {
        const widget = this.editorManager.currentEditor;
        const editor = widget?.editor;
        if (!widget || !(editor instanceof MonacoEditor) || editor instanceof MonacoDiffEditor || editor.uri.scheme !== 'file') {
            return undefined;
        }
        const repository = this.repositories.repositoryOf(editor.uri);
        if (!repository) {
            return undefined;
        }
        const path = this.repositories.relativePath(repository, editor.uri);
        return path ? { widget, repository, path } : undefined;
    }

    protected async toggleAnnotate(): Promise<void> {
        const target = this.currentEditorTarget();
        if (!target) {
            return;
        }
        const ui = await this.loadUi();
        if (!target.widget.isDisposed) {
            ui.toggle(target.widget, target.repository, target.path);
        }
    }

    protected loadUi(): Promise<AnnotateUi> {
        if (this.ui) {
            return this.ui;
        }
        const loading = import('./ui/annotate-ui.js').then(module => {
            const ui = module.createAnnotateUi(this.container);
            this.loadedUi = ui;
            return ui;
        });
        loading.catch(error => {
            console.error('Forge: could not load the annotations', error);
            this.ui = undefined;
        });
        this.ui = loading;
        return loading;
    }

    // -----------------------------------------------------------------------------------------------------
    // File History

    /**
     * The file of SHOW_FILE_HISTORY: a URI (string or URI) argument; the editor tab of a tab bar context menu
     * (its MouseEvent argument, the tab's URI is the selection); else the current editor (a file, or a
     * `forge-git:` revision).
     */
    protected historyTargetOf(arg: unknown): FileHistoryTarget | undefined {
        let uri: URI | undefined;
        if (typeof arg === 'string' && arg) {
            uri = arg.startsWith('/') ? URI.fromFilePath(arg) : new URI(arg);
        } else if (arg instanceof URI) {
            uri = arg;
        } else if (arg instanceof MouseEvent) {
            uri = UriSelection.getUri(this.selectionService.selection);
        } else {
            uri = this.editorManager.currentEditor?.editor.uri;
        }
        if (!uri) {
            return undefined;
        }
        const revision = revisionQueryOf(uri);
        if (revision) {
            return { repo: revision.repo, path: revision.path };
        }
        if (uri.scheme !== 'file') {
            return undefined;
        }
        const repository = this.repositories.repositoryOf(uri);
        const path = repository && this.repositories.relativePath(repository, uri);
        return repository && path ? { repo: repository.root, path } : undefined;
    }

    protected async showFileHistory(arg: unknown): Promise<void> {
        await this.repositories.ready;
        const target = this.historyTargetOf(arg);
        if (!target) {
            this.messages.info('Show History: the file is not under Git.');
            return;
        }
        this.historyState.setTarget(target);
        const widget = await this.toolWindows.show(ToolWindowId.GIT_LOG, true);
        if (hasSelectTab(widget)) {
            await widget.selectTab(GitToolWindowTabs.FILE_HISTORY);
        }
    }
}

/** «History» tab of the Git tool window: the history of the file of the last SHOW_FILE_HISTORY. */
@injectable()
export class FileHistoryTab implements GitToolWindowTab {

    readonly id = GitToolWindowTabs.FILE_HISTORY;
    readonly label = 'History';
    readonly order = 50;

    @inject(AnnotateContainer) protected readonly container!: interfaces.Container;

    async create(): Promise<GitToolWindowTabView> {
        const { createFileHistoryView } = await import('./ui/file-history-view.js');
        return createFileHistoryView(this.container);
    }
}
