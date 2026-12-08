import '../../../../src/browser/merge/style/merge.css';
import type * as monaco from '@theia/monaco-editor-core';
import { interfaces } from '@theia/core/shared/inversify';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { ForgeGitCommands } from '@forge/core';
import { GitMergeArgs, GitRepositories } from '../../git-frontend-api.js';
import type { MergeUi } from '../merge-api.js';
import { ConflictsDialog } from './conflicts-dialog.js';
import { MergeOutcome, MergeWidget, MergeWidgetServices } from './merge-widget.js';

/** Loaded with a dynamic import on the first conflicts dialog / merge editor. */
export function createMergeUi(container: interfaces.Container): MergeUi {
    return new MergeUiImpl(container);
}

function fileName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

class MergeUiImpl implements MergeUi {

    protected readonly repositories: GitRepositories;
    protected readonly shell: ApplicationShell;
    protected readonly messages: MessageService;
    protected readonly commands: CommandRegistry;
    protected readonly preferences: PreferenceService;
    protected dialog: ConflictsDialog | undefined;
    protected readonly widgets = new Map<string, MergeWidget>();
    /** Merge editors opened from the conflicts dialog: closing them returns to it (like WebStorm). */
    protected readonly fromDialog = new Set<string>();
    protected readonly widgetServices: MergeWidgetServices;

    constructor(container: interfaces.Container) {
        this.repositories = container.get<GitRepositories>(GitRepositories);
        this.shell = container.get(ApplicationShell);
        this.messages = container.get(MessageService);
        this.commands = container.get(CommandRegistry);
        this.preferences = container.get<PreferenceService>(PreferenceService);
        this.widgetServices = {
            resolve: (args, text) => this.resolve(args, text),
            acceptSide: (args, side) => this.acceptSide(args, side),
            confirm: async (title, message, ok) => (await new ConfirmDialog({ title, msg: message, ok, cancel: 'Cancel', maxWidth: 520 }).open()) === true,
            editorOptions: () => this.editorOptions(),
            closed: (args, outcome) => this.handleClosed(args, outcome)
        };
        this.preferences.onPreferenceChanged(event => {
            if (event.preferenceName.startsWith('editor.font') || event.preferenceName === 'editor.lineHeight') {
                this.widgets.forEach(widget => widget.updateEditorOptions());
            }
        });
    }

    async showConflicts(repo: string): Promise<void> {
        const current = this.dialog;
        if (current && !current.isDisposed) {
            if (current.repo === repo) {
                current.scheduleRefresh(0);
                current.activate();
                return;
            }
            current.close();
        }
        const dialog = new ConflictsDialog(repo, { repositories: this.repositories, error: message => this.messages.error(message) });
        this.dialog = dialog;
        const outcome = await dialog.open();
        if (this.dialog === dialog) {
            this.dialog = undefined;
        }
        if (outcome?.kind === 'merge') {
            await this.openMergeEditor({ repo, path: outcome.path }, true);
        } else if (outcome?.kind === 'continue') {
            await this.continueOperation(repo);
        }
    }

    openMerge(args: GitMergeArgs): Promise<void> {
        return this.openMergeEditor(args, false);
    }

    protected async openMergeEditor(args: GitMergeArgs, fromDialog: boolean): Promise<void> {
        const key = MergeWidget.idOf(args);
        const existing = this.widgets.get(key);
        if (existing && !existing.isDisposed) {
            if (fromDialog) {
                this.fromDialog.add(key);
            }
            await this.shell.activateWidget(existing.id);
            return;
        }
        let model;
        try {
            model = await this.repositories.server.getMergeModel(args.repo, args.path);
        } catch (error) {
            this.messages.error(`Cannot merge ${fileName(args.path)}: ${error instanceof Error ? error.message : String(error)}`);
            return this.returnToDialog(args.repo, fromDialog);
        }
        if (model.binary || model.ours === undefined || model.theirs === undefined) {
            this.messages.warn(model.binary
                ? `${fileName(args.path)} is a binary file: resolve it with Accept Yours or Accept Theirs.`
                : `${fileName(args.path)} was deleted on one side: resolve it with Accept Yours or Accept Theirs.`);
            return this.returnToDialog(args.repo, fromDialog);
        }
        const widget = new MergeWidget(args, model, this.widgetServices);
        this.widgets.set(key, widget);
        if (fromDialog) {
            this.fromDialog.add(key);
        }
        await this.shell.addWidget(widget, { area: 'main' });
        await this.shell.activateWidget(widget.id);
    }

    protected async returnToDialog(repo: string, fromDialog: boolean): Promise<void> {
        if (fromDialog) {
            await this.showConflicts(repo);
        }
    }

    protected handleClosed(args: GitMergeArgs, outcome: MergeOutcome): void {
        const key = MergeWidget.idOf(args);
        this.widgets.delete(key);
        const fromDialog = this.fromDialog.delete(key);
        this.afterMerge(args.repo, outcome, fromDialog).catch(error => console.error('Forge: after merge', error));
    }

    /** Back to the conflicts dialog (opened from it), or offer Continue once the last conflict is resolved. */
    protected async afterMerge(repo: string, outcome: MergeOutcome, fromDialog: boolean): Promise<void> {
        if (fromDialog) {
            await this.showConflicts(repo);
            return;
        }
        if (outcome === 'cancelled') {
            return;
        }
        const conflicts = await this.repositories.server.getConflicts(repo);
        if (conflicts.files.length > 0 || !conflicts.operation || conflicts.operation === 'bisect') {
            return;
        }
        const action = await this.messages.info('All conflicts have been resolved.', 'Continue');
        if (action === 'Continue') {
            await this.continueOperation(repo);
        }
    }

    protected async resolve(args: GitMergeArgs, text: string): Promise<boolean> {
        const result = await this.repositories.server.resolveConflict(args.repo, args.path, text);
        if (!result.ok) {
            this.messages.error(`Could not save the merge result of ${fileName(args.path)}: ${result.error || result.output}`);
        }
        return result.ok;
    }

    protected async acceptSide(args: GitMergeArgs, side: 'ours' | 'theirs'): Promise<boolean> {
        const result = await this.repositories.server.acceptConflictSide(args.repo, [args.path], side);
        if (!result.ok) {
            this.messages.error(`${side === 'ours' ? 'Accept Left' : 'Accept Right'} failed: ${result.error || result.output}`);
        }
        return result.ok;
    }

    /** ForgeGitCommands.CONTINUE_OPERATION (the rewrite module); the server call when it is not there. */
    protected async continueOperation(repo: string): Promise<void> {
        if (this.commands.getCommand(ForgeGitCommands.CONTINUE_OPERATION) && this.commands.isEnabled(ForgeGitCommands.CONTINUE_OPERATION, repo)) {
            await this.commands.executeCommand(ForgeGitCommands.CONTINUE_OPERATION, repo);
            return;
        }
        const result = await this.repositories.server.continueOperation(repo);
        if (!result.ok) {
            this.messages.error(`Continue failed: ${result.error || result.output}`);
        }
    }

    protected editorOptions(): monaco.editor.IEditorOptions {
        const fontFamily = this.preferences.get<string>('editor.fontFamily');
        const fontSize = this.preferences.get<number>('editor.fontSize');
        const lineHeight = this.preferences.get<number>('editor.lineHeight');
        return {
            ...(fontFamily ? { fontFamily } : {}),
            ...(fontSize ? { fontSize } : {}),
            ...(lineHeight ? { lineHeight } : {})
        };
    }
}
