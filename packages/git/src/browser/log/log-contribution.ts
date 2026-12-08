import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ForgeGitCommands, ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import type { GitToolWindowApi, GitToolWindowTab, GitToolWindowTabView } from '../branches/branches-api.js';
import { GitCommitActionArgs, GitLogSelection, GitRepositories, GitToolWindowTabs } from '../git-frontend-api.js';
import { isCommitActionArgs, isShowInLogArgs, LogActions, LogContainer, LogMenuGroups, LogView } from './log-api.js';

const CATEGORY = 'Git';

function hasSelectTab(widget: unknown): widget is GitToolWindowApi {
    return typeof widget === 'object' && widget !== null && typeof (widget as Partial<GitToolWindowApi>).selectTab === 'function';
}

/** «Log» tab of the Git tool window (first, Alt+9). Its view is a lazily loaded chunk. */
@injectable()
export class GitLogTab implements GitToolWindowTab {

    readonly id = GitToolWindowTabs.LOG;
    readonly label = 'Log';
    readonly order = 10;

    @inject(LogContainer) protected readonly container!: interfaces.Container;

    protected current: Promise<LogView> | undefined;

    async create(): Promise<GitToolWindowTabView> {
        const created = import('./ui/log-view.js').then(module => module.createLogView(this.container));
        this.current = created;
        created.catch(() => {
            if (this.current === created) {
                this.current = undefined;
            }
        });
        return created;
    }

    /** The view of the (last created) Git tool window, once the tab was opened. */
    get view(): Promise<LogView> | undefined {
        return this.current;
    }
}

/** Loads the commit actions chunk on first use. */
@injectable()
export class LogActionsLoader {

    @inject(LogContainer) protected readonly container!: interfaces.Container;

    protected loading: Promise<LogActions> | undefined;

    load(): Promise<LogActions> {
        if (!this.loading) {
            const loading = import('./ui/log-actions.js').then(module => module.createLogActions(this.container));
            loading.catch(error => {
                console.error('Forge: could not load the Log actions', error);
                this.loading = undefined;
            });
            this.loading = loading;
        }
        return this.loading;
    }
}

/**
 * Commands of the Log: Show Log (optionally revealing a commit) and the commit actions it owns
 * (Checkout Revision, New Branch from Commit…, New Tag…, Compare with Local, Copy Revision Number).
 * The actions take GitCommitActionArgs, else the Log selection. The Log context menu also lists the
 * rewrite module's commands (Cherry-pick, Revert, Reset, Interactive Rebase), run with the selection.
 */
@injectable()
export class LogCommandContribution implements CommandContribution, MenuContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(GitLogSelection) protected readonly selection!: GitLogSelection;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;
    @inject(GitLogTab) protected readonly tab!: GitLogTab;
    @inject(LogActionsLoader) protected readonly actions!: LogActionsLoader;
    @inject(MessageService) protected readonly messages!: MessageService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_LOG, category: CATEGORY, label: 'Show Log' }), {
            execute: (arg?: unknown) => this.showLog(arg),
            isEnabled: () => this.repositories.repositories.length > 0
        });
        const action = (id: string, label: string, run: (actions: LogActions, args: GitCommitActionArgs) => Promise<void>, single = true): void => {
            registry.registerCommand(Command.toDefaultLocalizedCommand({ id, category: CATEGORY, label }), {
                execute: async (arg?: unknown) => {
                    const args = this.argsOf(arg);
                    if (!args) {
                        this.messages.info('Select a commit in the Git Log first');
                        return;
                    }
                    await run(await this.actions.load(), args);
                },
                isEnabled: (arg?: unknown) => {
                    const args = this.argsOf(arg);
                    return !!args && (!single || args.oids.length === 1);
                }
            });
        };
        action(ForgeGitCommands.CHECKOUT_REVISION, 'Checkout Revision', (actions, args) => actions.checkoutRevision(args));
        action(ForgeGitCommands.NEW_BRANCH_FROM_COMMIT, 'New Branch from Commit…', (actions, args) => actions.newBranch(args));
        action(ForgeGitCommands.NEW_TAG, 'New Tag…', (actions, args) => actions.newTag(args));
        action(ForgeGitCommands.COMPARE_WITH_LOCAL, 'Compare with Local', (actions, args) => actions.compareWithLocal(args));
        action(ForgeGitCommands.COPY_REVISION, 'Copy Revision Number', (actions, args) => actions.copyRevision(args), false);
    }

    registerMenus(menus: MenuModelRegistry): void {
        const item = (group: string[], commandId: string, order: string, label?: string): void => {
            menus.registerMenuAction(group, label ? { commandId, order, label } : { commandId, order });
        };
        item(LogMenuGroups.CHECKOUT, ForgeGitCommands.CHECKOUT_REVISION, '1', 'Checkout Revision');
        item(LogMenuGroups.CHECKOUT, ForgeGitCommands.NEW_BRANCH_FROM_COMMIT, '2', 'New Branch…');
        item(LogMenuGroups.CHECKOUT, ForgeGitCommands.NEW_TAG, '3', 'New Tag…');
        // Owned by the rewrite module (labels from its command registrations); run with the Log selection.
        item(LogMenuGroups.REWRITE, ForgeGitCommands.CHERRY_PICK, '1');
        item(LogMenuGroups.REWRITE, ForgeGitCommands.REVERT_COMMIT, '2');
        item(LogMenuGroups.REWRITE, ForgeGitCommands.RESET_TO_COMMIT, '3');
        item(LogMenuGroups.REWRITE, ForgeGitCommands.INTERACTIVE_REBASE, '4');
        item(LogMenuGroups.COMPARE, ForgeGitCommands.COMPARE_WITH_LOCAL, '1', 'Compare with Local');
        item(LogMenuGroups.COMPARE, ForgeGitCommands.COPY_REVISION, '2', 'Copy Revision Number');
    }

    protected argsOf(arg: unknown): GitCommitActionArgs | undefined {
        return isCommitActionArgs(arg) ? arg : this.selection.selection;
    }

    /** Shows the Git tool window on its Log tab; with GitShowInLogArgs selects and reveals that commit. */
    protected async showLog(arg: unknown): Promise<void> {
        const widget = await this.toolWindows.show(ToolWindowId.GIT_LOG, true);
        if (hasSelectTab(widget)) {
            await widget.selectTab(GitToolWindowTabs.LOG);
        }
        const view = await this.tab.view;
        if (!view) {
            return;
        }
        view.focus?.();
        if (isShowInLogArgs(arg)) {
            const found = await view.reveal(arg);
            if (!found) {
                this.messages.warn(`Commit ${arg.oid.substring(0, 8)} was not found in the Log`);
            }
        }
    }
}
