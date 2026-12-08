import { inject, injectable } from '@theia/core/shared/inversify';
import { KeybindingContribution, KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { WidgetFactory, WidgetManager } from '@theia/core/lib/browser/widget-manager';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { ForgeGitCommands, ForgeGitContextKeys, ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import { ToolWindowContribution, ToolWindowRegistry } from '@forge/layout/lib/browser/tool-window-registry';
import { COMMIT_VIEW_ID, CommitContainer, CommitUi, CommitView, CommitViewCommands, CommitViewContextKeys } from './commit-view-api.js';

/**
 * The eager part of the Commit tool window: its stripe button (replacing layout's stock SCM-backed one),
 * the widget factory, Ctrl+K / Ctrl+Alt+K and the keys inside the window. The widget and everything
 * it needs is a separate chunk loaded on first open (`import('./commit-ui.js')`).
 */
@injectable()
export class CommitContribution implements ToolWindowContribution, CommandContribution, KeybindingContribution, WidgetFactory {

    readonly id = COMMIT_VIEW_ID;

    @inject(CommitContainer) protected readonly container!: CommitContainer;
    @inject(WidgetManager) protected readonly widgetManager!: WidgetManager;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;

    protected ui: Promise<CommitUi> | undefined;
    protected loadedView: CommitView | undefined;

    registerToolWindows(registry: ToolWindowRegistry): void {
        registry.register({
            id: ToolWindowId.COMMIT,
            label: 'Commit',
            iconClass: 'forge-icon forge-icon-commit',
            defaultZone: 'leftTop',
            order: 20,
            ownsWidget: widgetId => widgetId === COMMIT_VIEW_ID,
            // Through the WidgetManager so Theia stores the window in the layout and restores it.
            open: (): Promise<Widget> => this.widgetManager.getOrCreateWidget(COMMIT_VIEW_ID)
        }, { override: true });
    }

    /** WidgetFactory: loads the chunk on first use. */
    async createWidget(): Promise<Widget> {
        const ui = await this.loadUi();
        const view = ui.getOrCreateView();
        this.loadedView = view;
        return view;
    }

    protected loadUi(): Promise<CommitUi> {
        if (!this.ui) {
            const loading = import('./commit-ui.js').then(module => module.createCommitUi(this.container));
            loading.catch(error => {
                console.error('Forge git: could not load the Commit tool window', error);
                this.ui = undefined;
            });
            this.ui = loading;
        }
        return this.ui;
    }

    protected async showView(): Promise<CommitView | undefined> {
        await this.toolWindows.show(ToolWindowId.COMMIT, true);
        const view = this.loadedView;
        return view && !view.isDisposed ? view : undefined;
    }

    registerCommands(registry: CommandRegistry): void {
        const report = (what: string) => (error: unknown) => console.error(`Forge git: could not ${what}`, error);
        registry.registerCommand({ id: ForgeGitCommands.COMMIT, category: 'Git', label: 'Commit…' }, {
            execute: () => this.showView().then(view => view?.focusMessage()).catch(report('open the Commit tool window'))
        });
        registry.registerCommand({ id: ForgeGitCommands.COMMIT_AND_PUSH, category: 'Git', label: 'Commit and Push…' }, {
            execute: () => this.showView().then(async view => {
                if (!view) {
                    return;
                }
                if (view.hasIncludedChanges()) {
                    await view.commit(true);
                } else {
                    view.focusMessage();
                }
            }).catch(report('commit and push'))
        });
        registry.registerCommand({ id: CommitViewCommands.COMMIT_FROM_MESSAGE }, {
            execute: () => this.loadedView?.commit(false).catch(report('commit')),
            isEnabled: () => !!this.loadedView && !this.loadedView.isDisposed
        });
    }

    registerKeybindings(keybindings: KeybindingRegistry): void {
        keybindings.registerKeybinding({
            command: CommitViewCommands.COMMIT_FROM_MESSAGE,
            keybinding: 'ctrlcmd+enter',
            when: ForgeGitContextKeys.COMMIT_MESSAGE_FOCUS
        });
        // Registered by the lazy chunk; until it is loaded the keys stay with whoever else wants them.
        keybindings.registerKeybinding({ command: CommitViewCommands.SHOW_DIFF, keybinding: 'ctrlcmd+d', when: CommitViewContextKeys.TREE_FOCUS });
        keybindings.registerKeybinding({ command: CommitViewCommands.JUMP_TO_SOURCE, keybinding: 'f4', when: CommitViewContextKeys.TREE_FOCUS });
        keybindings.registerKeybinding({ command: CommitViewCommands.ROLLBACK, keybinding: 'ctrlcmd+alt+z', when: CommitViewContextKeys.TREE_FOCUS });
    }
}
