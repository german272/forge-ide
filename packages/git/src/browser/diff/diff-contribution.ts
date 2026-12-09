import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { ContextKey, ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { Saveable } from '@theia/core/lib/browser/saveable';
import { CommandContribution, CommandHandler, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeGitCommands, ForgeGitContextKeys } from '@forge/core';
import type { GitRepository } from '../../common/git-protocol.js';
import { GitOpenDiffArgs, GitRepositories } from '../git-frontend-api.js';
import { DiffContainer, DiffUi, GutterUi } from './diff-api.js';
import { diffArgsOf, diffUriOf } from './git-revision-uri.js';
import { fileName, joinRepoPath, relativeRepoPath, resolveDiffSides, WORKING_COPY } from './logic/revision-query.js';

interface FileTarget {
    readonly widget: EditorWidget;
    readonly repository: GitRepository;
    /** Repository-relative path. */
    readonly path: string;
    readonly uri: URI;
}

/**
 * The startup part of the diff module: commands (OPEN_DIFF, F7 / Shift+F7, Ctrl+Alt+Z), the
 * `forgeDiffFocus` context key and the editor tracking that loads the diff UI (first Forge diff editor)
 * and the change gutter (first editor of a file inside a repository) with a dynamic import.
 */
@injectable()
export class ForgeDiffContribution implements CommandContribution, FrontendApplicationContribution {

    @inject(DiffContainer) protected readonly container!: interfaces.Container;
    @inject(EditorManager) protected readonly editorManager!: EditorManager;
    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(ContextKeyService) protected readonly contextKeyService!: ContextKeyService;
    @inject(MessageService) protected readonly messages!: MessageService;

    protected diffFocusKey: ContextKey<boolean> | undefined;
    protected diffUi: Promise<DiffUi> | undefined;
    protected loadedDiffUi: DiffUi | undefined;
    protected gutterUi: Promise<GutterUi> | undefined;
    protected loadedGutterUi: GutterUi | undefined;
    /** OPEN_DIFF arguments by diff URI while the editor opens (line, selectHunks are not in the URI). */
    protected readonly pendingArgs = new Map<string, GitOpenDiffArgs>();

    onStart(): void {
        this.diffFocusKey = this.contextKeyService.createKey<boolean>(ForgeGitContextKeys.DIFF_FOCUS, false);
        this.editorManager.onCreated(widget => this.handleEditor(widget));
        for (const widget of this.editorManager.all) {
            this.handleEditor(widget);
        }
        // A repository found later (git init, a nested clone): give its open files the gutter.
        this.repositories.onDidChangeRepositories(() => {
            for (const widget of this.editorManager.all) {
                this.handleFileEditor(widget);
            }
        });
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand({ id: ForgeGitCommands.OPEN_DIFF, label: 'Show Diff', category: 'Git' }, {
            execute: (args?: GitOpenDiffArgs) => {
                const target = args ?? this.currentFileDiffArgs();
                return target ? this.openDiff(target) : undefined;
            },
            isEnabled: (args?: GitOpenDiffArgs) => !!args || !!this.currentFileDiffArgs()
        });
        registry.registerCommand({ id: ForgeGitCommands.DIFF_NEXT_CHANGE, label: 'Next Change', category: 'Diff' }, {
            execute: () => this.navigate(1),
            isEnabled: () => !!this.currentDiffWidget()
        });
        registry.registerCommand({ id: ForgeGitCommands.DIFF_PREVIOUS_CHANGE, label: 'Previous Change', category: 'Diff' }, {
            execute: () => this.navigate(-1),
            isEnabled: () => !!this.currentDiffWidget()
        });
        // The Commit tool window (git-frontend-module) handles Ctrl+Alt+Z for its selected files; this
        // handler covers the focused editor. Whoever registers second adds a handler to the same command.
        const rollback: CommandHandler = {
            execute: () => this.rollbackCurrentFile(),
            isEnabled: () => !!this.rollbackTarget(),
            isVisible: () => !!this.rollbackTarget()
        };
        if (registry.getCommand(ForgeGitCommands.ROLLBACK_FILE)) {
            registry.registerHandler(ForgeGitCommands.ROLLBACK_FILE, rollback);
        } else {
            registry.registerCommand({ id: ForgeGitCommands.ROLLBACK_FILE, label: 'Rollback…', category: 'Git' }, rollback);
        }
    }

    async openDiff(args: GitOpenDiffArgs): Promise<EditorWidget> {
        const uri = diffUriOf(args);
        const key = uri.toString();
        this.pendingArgs.set(key, args);
        try {
            const line = args.line && args.line > 0 ? args.line - 1 : undefined;
            const widget = await this.editorManager.open(uri, {
                mode: args.preserveFocus ? 'reveal' : 'activate',
                selection: line !== undefined ? { start: { line, character: 0 }, end: { line, character: 0 } } : undefined
            });
            await this.attachDiff(widget, args);
            return widget;
        } finally {
            this.pendingArgs.delete(key);
        }
    }

    protected handleEditor(widget: EditorWidget): void {
        const uri = widget.editor.uri;
        const args = diffArgsOf(uri);
        if (args) {
            this.attachDiff(widget, this.pendingArgs.get(uri.toString()) ?? args).catch(error =>
                console.error('Forge: could not set up the diff editor', error));
            return;
        }
        if (widget.editor instanceof MonacoDiffEditor) {
            // Not a git diff (Compare With, Local History, a shelf): only the WebStorm look.
            this.loadDiffUi().then(ui => ui.attachLook(widget)).catch(error =>
                console.error('Forge: could not style the diff editor', error));
            return;
        }
        this.handleFileEditor(widget);
    }

    protected handleFileEditor(widget: EditorWidget): void {
        const editor = widget.editor;
        if (editor.uri.scheme !== 'file' || !(editor instanceof MonacoEditor) || editor instanceof MonacoDiffEditor) {
            return;
        }
        if (this.loadedGutterUi?.isAttached(widget)) {
            return;
        }
        this.attachGutter(widget).catch(error => console.error('Forge: could not set up the change gutter', error));
    }

    protected async attachGutter(widget: EditorWidget): Promise<void> {
        await this.repositories.ready;
        if (widget.isDisposed) {
            return;
        }
        const repository = this.repositories.repositoryOf(widget.editor.uri);
        if (!repository) {
            return;
        }
        const ui = await this.loadGutterUi();
        if (!widget.isDisposed) {
            ui.attach(widget, repository);
        }
    }

    protected async attachDiff(widget: EditorWidget, args: GitOpenDiffArgs): Promise<void> {
        const ui = await this.loadDiffUi();
        if (!widget.isDisposed) {
            ui.attach(widget, args);
        }
    }

    protected loadDiffUi(): Promise<DiffUi> {
        if (this.diffUi) {
            return this.diffUi;
        }
        const loading = import('./ui/diff-ui.js').then(module => {
            const ui = module.createDiffUi(this.container, { setDiffFocus: focused => this.diffFocusKey?.set(focused) });
            this.loadedDiffUi = ui;
            return ui;
        });
        loading.catch(error => {
            console.error('Forge: could not load the diff editor UI', error);
            this.diffUi = undefined;
        });
        this.diffUi = loading;
        return loading;
    }

    protected loadGutterUi(): Promise<GutterUi> {
        if (this.gutterUi) {
            return this.gutterUi;
        }
        const loading = import('./ui/gutter-ui.js').then(module => {
            const ui = module.createGutterUi(this.container);
            this.loadedGutterUi = ui;
            return ui;
        });
        loading.catch(error => {
            console.error('Forge: could not load the change gutter', error);
            this.gutterUi = undefined;
        });
        this.gutterUi = loading;
        return loading;
    }

    protected currentDiffWidget(): EditorWidget | undefined {
        const widget = this.editorManager.currentEditor;
        return widget && this.loadedDiffUi?.isAttached(widget) ? widget : undefined;
    }

    protected navigate(direction: 1 | -1): void {
        const widget = this.currentDiffWidget();
        if (widget) {
            this.loadedDiffUi?.navigate(widget, direction);
        }
    }

    /** OPEN_DIFF without arguments (command palette): HEAD ↔ working copy of the current editor's file. */
    protected currentFileDiffArgs(): GitOpenDiffArgs | undefined {
        const widget = this.editorManager.currentEditor;
        const target = widget && this.fileTargetOf(widget);
        return target ? { repo: target.repository.root, path: target.path } : undefined;
    }

    /** The working copy file of an editor (a diff editor's right side), with its repository. */
    protected fileTargetOf(widget: EditorWidget): FileTarget | undefined {
        let uri: URI | undefined = widget.editor.uri;
        const diffArgs = diffArgsOf(uri);
        if (diffArgs) {
            uri = resolveDiffSides(diffArgs).rightRef === WORKING_COPY ? URI.fromFilePath(joinRepoPath(diffArgs.repo, diffArgs.path)) : undefined;
        } else if (uri.scheme !== 'file') {
            uri = undefined;
        }
        if (!uri) {
            return undefined;
        }
        const repository = this.repositories.repositoryOf(uri);
        const path = repository && relativeRepoPath(repository.root, uri.path.fsPath());
        return repository && path ? { widget, repository, path, uri } : undefined;
    }

    protected rollbackTarget(): FileTarget | undefined {
        const widget = this.editorManager.activeEditor;
        return widget && this.fileTargetOf(widget);
    }

    protected async rollbackCurrentFile(): Promise<void> {
        const target = this.rollbackTarget();
        if (!target) {
            return;
        }
        const confirmed = await new ConfirmDialog({
            title: 'Rollback Changes',
            msg: `Rollback changes in ${fileName(target.path)}?`,
            ok: 'Rollback',
            cancel: 'Cancel'
        }).open();
        if (!confirmed) {
            return;
        }
        const result = await this.repositories.server.rollback(target.repository.root, [target.path]);
        if (!result.ok) {
            this.messages.error(`Rollback failed: ${result.error || result.output}`);
            return;
        }
        // Unsaved edits would win over the restored file on the next save: reload them from disk.
        const reverted = new Set<Saveable>();
        for (const widget of this.editorManager.all) {
            const file = this.fileTargetOf(widget);
            const saveable = widget.saveable;
            if (file && file.uri.isEqual(target.uri) && saveable.dirty && saveable.revert && !reverted.has(saveable)) {
                reverted.add(saveable);
                await saveable.revert();
            }
        }
        await this.repositories.refreshFiles([target.uri]);
    }
}
