import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { ForgeGitCommands, ToolWindowId } from '@forge/core';
import { ToolWindowManager } from '@forge/layout/lib/browser/tool-window-manager';
import type { GitAskpassRequest } from '../../common/git-protocol.js';
import { GitClientEvents, GitPushDialogArgs, GitRepositories } from '../git-frontend-api.js';
import { BranchesContainer, GIT_CONSOLE_TAB_ID, GitToolWindowApi } from './branches-api.js';
import { BranchesUiLoader } from './branches-ui-loader.js';

const CATEGORY = 'Git';

function isPushArgs(arg: unknown): arg is GitPushDialogArgs {
    return typeof arg === 'object' && arg !== null && !(arg instanceof Event);
}

function hasSelectTab(widget: unknown): widget is GitToolWindowApi {
    return typeof widget === 'object' && widget !== null && typeof (widget as Partial<GitToolWindowApi>).selectTab === 'function';
}

/**
 * Git commands of branches-frontend-module: branches popup (Ctrl+Shift+`), Push (Ctrl+Shift+K),
 * Update Project (Ctrl+T), Fetch, Show Console. Keys are bound by @forge/keymap. The UI behind them
 * is a lazily loaded chunk.
 */
@injectable()
export class BranchesCommandContribution implements CommandContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(BranchesUiLoader) protected readonly ui!: BranchesUiLoader;
    @inject(ToolWindowManager) protected readonly toolWindows!: ToolWindowManager;

    registerCommands(registry: CommandRegistry): void {
        const hasRepo = () => this.repositories.repositories.length > 0;
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.BRANCHES, category: CATEGORY, label: 'Branches…' }), {
            // Keyboard / command palette: centered; the title bar and status bar pass their element.
            execute: (arg?: unknown) => this.ui.togglePopup({ anchor: arg instanceof HTMLElement ? arg : undefined }),
            isEnabled: hasRepo
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.PUSH, category: CATEGORY, label: 'Push…' }), {
            execute: async (arg?: unknown) => (await this.ui.load()).openPushDialog(isPushArgs(arg) ? arg : undefined),
            isEnabled: hasRepo
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.UPDATE_PROJECT, category: CATEGORY, label: 'Update Project' }), {
            execute: async () => (await this.ui.load()).updateProject(),
            isEnabled: hasRepo
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.FETCH, category: CATEGORY, label: 'Fetch' }), {
            execute: async () => (await this.ui.load()).fetchAll(),
            isEnabled: hasRepo
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_CONSOLE, category: CATEGORY, label: 'Show Git Console' }), {
            execute: () => this.showConsole()
        });
    }

    protected async showConsole(): Promise<void> {
        const widget = await this.toolWindows.show(ToolWindowId.GIT_LOG, true);
        if (hasSelectTab(widget)) {
            await widget.selectTab(GIT_CONSOLE_TAB_ID);
        }
    }
}

/**
 * Answers git's credential prompts: every onAskpass request opens the modal askpass dialog (a lazily
 * loaded chunk), one at a time; queued requests wait for the previous dialog.
 */
@injectable()
export class AskpassController implements FrontendApplicationContribution {

    @inject(GitClientEvents) protected readonly events!: GitClientEvents;
    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(BranchesContainer) protected readonly container!: interfaces.Container;

    protected readonly queue: GitAskpassRequest[] = [];
    protected running = false;
    protected readonly toDispose = new DisposableCollection();

    onStart(): void {
        this.toDispose.push(this.events.onAskpass(request => {
            this.queue.push(request);
            this.drain().catch(error => console.error('Forge: askpass', error));
        }));
    }

    onStop(): void {
        this.toDispose.dispose();
    }

    protected async drain(): Promise<void> {
        if (this.running) {
            return;
        }
        this.running = true;
        try {
            let request = this.queue.shift();
            while (request) {
                await this.answer(request);
                request = this.queue.shift();
            }
        } finally {
            this.running = false;
        }
    }

    protected async answer(request: GitAskpassRequest): Promise<void> {
        let value: string | undefined;
        try {
            const { showAskpassDialog } = await import('./ui/askpass-dialog.js');
            const repo = this.repositories.repositories.find(candidate => candidate.root === request.repo);
            value = await showAskpassDialog(request, repo?.name);
        } catch (error) {
            console.error('Forge: could not show the askpass dialog', error);
            value = undefined;
        }
        await this.repositories.server.answerAskpass(request.id, value);
    }
}
