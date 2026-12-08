import { inject, injectable, interfaces, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { ForgeGitCommands } from '@forge/core';
import type { GitOperation } from '../../common/git-protocol.js';
import { GitCommitActionArgs, GitLogSelection, GitRepositories } from '../git-frontend-api.js';
import { REWRITE_OPERATION_MENU_COMMAND, RewriteContainer, RewriteUi, canSkip, isCommitActionArgs, isRewriteOperation } from './rewrite-api.js';

const CATEGORY = 'Git';

/** Loads the rewrite UI chunk (dialogs, operations, notifications) on first use. */
@injectable()
export class RewriteUiLoader {

    @inject(RewriteContainer) protected readonly container!: interfaces.Container;

    protected loading: Promise<RewriteUi> | undefined;

    load(): Promise<RewriteUi> {
        if (this.loading) {
            return this.loading;
        }
        const loading = import('./ui/rewrite-ui.js').then(module => module.createRewriteUi(this.container));
        loading.catch(error => {
            console.error('Forge: could not load the rewrite UI', error);
            this.loading = undefined;
        });
        this.loading = loading;
        return loading;
    }
}

/**
 * Commit actions of the Log (Cherry-Pick, Revert Commit, Reset Current Branch to Here…, Interactive Rebase
 * from Here…) and Continue / Abort / Skip of the operation in progress. The commit actions take
 * GitCommitActionArgs (Log context menu) or, from the palette, the Log selection.
 */
@injectable()
export class RewriteCommandContribution implements CommandContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(RewriteUiLoader) protected readonly ui!: RewriteUiLoader;
    /** Bound by the Log module; absent (or empty) until the Log exists. */
    @inject(GitLogSelection) @optional() protected readonly logSelection: GitLogSelection | undefined;

    registerCommands(registry: CommandRegistry): void {
        const commitCommand = (id: string, label: string, run: (ui: RewriteUi, args: GitCommitActionArgs) => Promise<void>): void => {
            registry.registerCommand(Command.toDefaultLocalizedCommand({ id, category: CATEGORY, label }), {
                execute: async (arg?: unknown) => {
                    const args = this.commitArgs(arg);
                    if (args) {
                        await run(await this.ui.load(), args);
                    }
                },
                isEnabled: (arg?: unknown) => this.commitArgs(arg) !== undefined
            });
        };
        commitCommand(ForgeGitCommands.CHERRY_PICK, 'Cherry-Pick', (ui, args) => ui.cherryPick(args));
        commitCommand(ForgeGitCommands.REVERT_COMMIT, 'Revert Commit', (ui, args) => ui.revert(args));
        commitCommand(ForgeGitCommands.RESET_TO_COMMIT, 'Reset Current Branch to Here…', (ui, args) => ui.resetToCommit(args));
        commitCommand(ForgeGitCommands.INTERACTIVE_REBASE, 'Interactive Rebase from Here…', (ui, args) => ui.interactiveRebase(args));

        const operationCommand = (id: string, label: string, applies: (operation: GitOperation | undefined) => boolean,
            run: (ui: RewriteUi, repo: string) => Promise<void>): void => {
            registry.registerCommand(Command.toDefaultLocalizedCommand({ id, category: CATEGORY, label }), {
                execute: async (arg?: unknown) => {
                    const repo = this.operationRepo(arg, applies);
                    if (repo) {
                        await run(await this.ui.load(), repo);
                    }
                },
                isEnabled: (arg?: unknown) => this.operationRepo(arg, applies) !== undefined
            });
        };
        operationCommand(ForgeGitCommands.CONTINUE_OPERATION, 'Continue Rebase/Merge/Cherry-Pick', isRewriteOperation, (ui, repo) => ui.continueOperation(repo));
        operationCommand(ForgeGitCommands.ABORT_OPERATION, 'Abort Rebase/Merge/Cherry-Pick', isRewriteOperation, (ui, repo) => ui.abortOperation(repo));
        operationCommand(ForgeGitCommands.SKIP_OPERATION, 'Skip Commit', canSkip, (ui, repo) => ui.skipOperation(repo));
        // No label: not in the palette; the status bar item runs it.
        registry.registerCommand({ id: REWRITE_OPERATION_MENU_COMMAND }, {
            execute: async (arg?: unknown) => {
                const repo = this.operationRepo(arg, isRewriteOperation);
                if (repo) {
                    await (await this.ui.load()).showOperationMenu(repo);
                }
            }
        });
    }

    /** The explicit args, else the Log selection (palette). */
    protected commitArgs(arg: unknown): GitCommitActionArgs | undefined {
        if (isCommitActionArgs(arg)) {
            return arg;
        }
        const selection = this.logSelection?.selection;
        return selection && isCommitActionArgs(selection) ? selection : undefined;
    }

    /** The repository root given as the arg, else the first repository (primary first) with an applicable operation. */
    protected operationRepo(arg: unknown, applies: (operation: GitOperation | undefined) => boolean): string | undefined {
        if (typeof arg === 'string') {
            return applies(this.repositories.getStatus(arg)?.operation) ? arg : undefined;
        }
        const primary = this.repositories.primary;
        const candidates = primary ? [primary, ...this.repositories.repositories.filter(repo => repo !== primary)] : this.repositories.repositories;
        return candidates.find(repo => applies(this.repositories.getStatus(repo.root)?.operation))?.root;
    }
}
