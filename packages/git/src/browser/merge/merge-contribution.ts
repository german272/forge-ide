import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickInputService, QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { ForgeGitCommands } from '@forge/core';
import type { GitStatus } from '../../common/git-protocol.js';
import { GitMergeArgs, GitRepositories } from '../git-frontend-api.js';
import { MergeContainer, MergeUi } from './merge-api.js';
import { ConflictEpisodes, conflictCount, conflictsMessage } from './logic/conflict-watch.js';

const CATEGORY = 'Git';

function isMergeArgs(arg: unknown): arg is GitMergeArgs {
    return typeof arg === 'object' && arg !== null
        && typeof (arg as Partial<GitMergeArgs>).repo === 'string' && typeof (arg as Partial<GitMergeArgs>).path === 'string';
}

interface ConflictPick extends QuickPickItem {
    readonly args: GitMergeArgs;
}

/**
 * The startup part of the merge module: SHOW_CONFLICTS / OPEN_MERGE and a tiny status listener that opens
 * the conflicts dialog when conflicts appear (once per episode; conflicts already there at startup get a
 * notification). The dialog and the three-pane merge editor are a lazily loaded chunk (ui/merge-ui.ts).
 */
@injectable()
export class MergeContribution implements CommandContribution, FrontendApplicationContribution {

    @inject(MergeContainer) protected readonly container!: interfaces.Container;
    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(QuickInputService) protected readonly quickInput!: QuickInputService;

    protected readonly episodes = new ConflictEpisodes();
    protected ui: Promise<MergeUi> | undefined;

    onStart(): void {
        this.repositories.onDidChangeStatus(status => this.handleStatus(status));
        this.repositories.onDidChangeRepositories(() => {
            this.episodes.retainOnly(new Set(this.repositories.repositories.map(repository => repository.root)));
            this.seedKnownStatuses();
        });
        this.repositories.ready.then(() => this.seedKnownStatuses())
            .catch(error => console.warn('Forge merge: git model did not start', error));
    }

    /** Statuses that arrived before this listener saw them count as «already there at startup». */
    protected seedKnownStatuses(): void {
        for (const repository of this.repositories.repositories) {
            const status = this.repositories.getStatus(repository.root);
            if (status && !this.episodes.has(repository.root)) {
                this.handleStatus(status);
            }
        }
    }

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.SHOW_CONFLICTS, category: CATEGORY, label: 'Resolve Conflicts…' }), {
            execute: (arg?: unknown) => this.showConflicts(typeof arg === 'string' ? arg : undefined),
            isEnabled: (arg?: unknown) => typeof arg === 'string' || this.conflictedRepos().length > 0
        });
        registry.registerCommand(Command.toDefaultLocalizedCommand({ id: ForgeGitCommands.OPEN_MERGE, category: CATEGORY, label: 'Merge Conflicted File…' }), {
            execute: async (arg?: unknown) => {
                const args = isMergeArgs(arg) ? arg : await this.pickConflictedFile();
                if (args) {
                    await (await this.loadUi()).openMerge(args);
                }
            },
            isEnabled: (arg?: unknown) => isMergeArgs(arg) || this.conflictedRepos().length > 0
        });
    }

    protected handleStatus(status: GitStatus): void {
        const count = conflictCount(status);
        const reaction = this.episodes.update(status.repo, count);
        if (reaction === 'open-dialog') {
            this.showConflicts(status.repo).catch(error => console.error('Forge: could not open the conflicts dialog', error));
        } else if (reaction === 'notify') {
            this.messages.warn(`${conflictsMessage(count)}. Resolve them to finish the ${status.operation ?? 'operation'}.`, 'Resolve…').then(action => {
                if (action) {
                    return this.showConflicts(status.repo);
                }
                return undefined;
            }).catch(error => console.error('Forge: could not open the conflicts dialog', error));
        }
    }

    protected conflictedRepos(): string[] {
        return this.repositories.repositories
            .map(repository => repository.root)
            .filter(root => conflictCount(this.repositories.getStatus(root)) > 0);
    }

    protected async showConflicts(repo: string | undefined): Promise<void> {
        const target = repo ?? this.conflictedRepos()[0] ?? this.repositories.primary?.root;
        if (!target) {
            this.messages.info('No Git repository in this project.');
            return;
        }
        await (await this.loadUi()).showConflicts(target);
    }

    protected async pickConflictedFile(): Promise<GitMergeArgs | undefined> {
        const items: ConflictPick[] = [];
        const several = this.repositories.repositories.length > 1;
        for (const root of this.conflictedRepos()) {
            const repository = this.repositories.repositories.find(r => r.root === root);
            for (const change of this.repositories.getStatus(root)?.changes ?? []) {
                if (change.kind === 'conflict') {
                    const slash = change.path.lastIndexOf('/');
                    items.push({
                        label: change.path.substring(slash + 1),
                        description: [several ? repository?.name : undefined, slash > 0 ? change.path.substring(0, slash) : undefined].filter(Boolean).join(' · '),
                        args: { repo: root, path: change.path }
                    });
                }
            }
        }
        if (items.length === 0) {
            this.messages.info('There are no conflicted files.');
            return undefined;
        }
        if (items.length === 1) {
            return items[0].args;
        }
        const picked = await this.quickInput.showQuickPick(items, { placeholder: 'Conflicted file to merge' });
        return picked?.args;
    }

    protected loadUi(): Promise<MergeUi> {
        if (this.ui) {
            return this.ui;
        }
        const loading = import('./ui/merge-ui.js').then(module => module.createMergeUi(this.container));
        loading.catch(error => {
            console.error('Forge: could not load the merge UI', error);
            this.ui = undefined;
        });
        this.ui = loading;
        return loading;
    }
}
