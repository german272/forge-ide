import '../../../../src/browser/branches/style/branches.css';
import '../../../../src/browser/rewrite/style/rewrite.css';
import { interfaces } from '@theia/core/shared/inversify';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { MessageService } from '@theia/core/lib/common/message-service';
import { ProgressService } from '@theia/core/lib/common/progress-service';
import { QuickInputService, QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import type { GitOperationResult } from '../../../common/git-protocol.js';
import type { GitStoppedResult } from '../../../common/git-advanced-protocol.js';
import { GitCommitActionArgs, GitRepositories } from '../../git-frontend-api.js';
import { RewriteOperation, RewriteUi, canSkip, isRewriteOperation, operationTitle } from '../rewrite-api.js';
import { showRebaseDialog } from './rebase-dialog.js';
import { ResetDialog } from './reset-dialog.js';

function short(oid: string): string {
    return oid.substring(0, 8);
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function failure(error: unknown): GitStoppedResult {
    return { ok: false, output: '', error: error instanceof Error ? error.message : String(error) };
}

async function confirm(title: string, message: string, ok: string, className: string): Promise<boolean> {
    const dialog = new ConfirmDialog({ title, msg: message, ok, cancel: 'Cancel', maxWidth: 520 });
    dialog.addClass(className);
    return (await dialog.open()) === true;
}

interface OperationMenuItem extends QuickPickItem {
    readonly run: () => Promise<void>;
}

/** The lazily loaded part of the rewrite module: dialogs, the operations and their notifications. */
class RewriteUiImpl implements RewriteUi {

    protected readonly repositories: GitRepositories;
    protected readonly messages: MessageService;
    protected readonly progress: ProgressService;
    protected readonly quickInput: QuickInputService;

    constructor(container: interfaces.Container) {
        this.repositories = container.get<GitRepositories>(GitRepositories);
        this.messages = container.get(MessageService);
        this.progress = container.get(ProgressService);
        this.quickInput = container.get<QuickInputService>(QuickInputService);
    }

    async cherryPick(args: GitCommitActionArgs): Promise<void> {
        const result = await this.run('Cherry-picking…', () => this.repositories.server.cherryPick(args.repo, args.oids));
        this.report(args.repo, 'Cherry-Pick', result,
            args.oids.length === 1 ? `Cherry-picked ${short(args.oids[0])}` : `Cherry-picked ${plural(args.oids.length, 'commit')}`);
    }

    async revert(args: GitCommitActionArgs): Promise<void> {
        const result = await this.run('Reverting…', () => this.repositories.server.revert(args.repo, args.oids));
        this.report(args.repo, 'Revert', result,
            args.oids.length === 1 ? `Reverted ${short(args.oids[0])}` : `Reverted ${plural(args.oids.length, 'commit')}`);
    }

    async resetToCommit(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        const branch = this.repositories.getStatus(args.repo)?.branch.head;
        const mode = await new ResetDialog(`Reset ${branch ? `'${branch}'` : 'HEAD'} to ${short(oid)}`).open();
        if (!mode) {
            return;
        }
        if (mode === 'hard' && !await confirm('Hard Reset',
            `Reset ${branch ? `'${branch}'` : 'HEAD'} to ${short(oid)}? All local changes to tracked files will be lost.`, 'Reset', 'forge-reset-hard-confirm')) {
            return;
        }
        const result = await this.run('Resetting…', () => this.repositories.server.reset(args.repo, oid, mode));
        this.report(args.repo, 'Reset', result, `Reset ${branch ? `'${branch}'` : 'HEAD'} to ${short(oid)} (${mode})`);
    }

    async interactiveRebase(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        let plan;
        try {
            plan = await this.progress.withProgress('Loading commits…', 'window', () => this.repositories.server.getRebasePlan(args.repo, oid));
        } catch (error) {
            this.messages.error(`Interactive Rebase failed: ${failure(error).error}`);
            return;
        }
        if (plan.commits.length === 0) {
            this.messages.warn(`Interactive Rebase: ${plan.blocked ?? 'there are no commits to rebase'}`);
            return;
        }
        const entries = await showRebaseDialog(plan, this.repositories.getStatus(args.repo)?.branch.head);
        if (!entries) {
            return;
        }
        const result = await this.run('Rebasing…', () => this.repositories.server.interactiveRebase({ repo: args.repo, upstream: plan.upstream, entries }));
        this.report(args.repo, 'Rebase', result, `Rebased ${plural(entries.filter(e => e.action !== 'drop').length, 'commit')}`);
    }

    async continueOperation(repo: string): Promise<void> {
        const operation = this.operation(repo);
        if (!operation) {
            return;
        }
        const title = operationTitle(operation);
        const result = await this.run(`Continuing ${title.toLowerCase()}…`, () => this.repositories.server.continueOperation(repo));
        this.report(repo, title, result, `${title} completed`);
    }

    async abortOperation(repo: string): Promise<void> {
        const operation = this.operation(repo);
        if (!operation) {
            return;
        }
        const title = operationTitle(operation);
        const detail = operation === 'rebase'
            ? 'The branch returns to its state before the rebase; commits already rebased and conflict resolutions are discarded.'
            : `The ${title.toLowerCase()} and its conflict resolutions are discarded.`;
        if (!await confirm(`Abort ${title}`, `Abort the ${title.toLowerCase()}? ${detail}`, 'Abort', 'forge-rewrite-abort-confirm')) {
            return;
        }
        const result: GitOperationResult = await this.run(`Aborting ${title.toLowerCase()}…`, () => this.repositories.server.abortOperation(repo));
        this.report(repo, `Abort ${title}`, result, `${title} aborted`);
    }

    async skipOperation(repo: string): Promise<void> {
        const operation = this.operation(repo);
        if (!operation || !canSkip(operation)) {
            return;
        }
        const title = operationTitle(operation);
        const result = await this.run('Skipping commit…', () => this.repositories.server.skipOperation(repo));
        this.report(repo, title, result, `${title} completed`);
    }

    async showOperationMenu(repo: string): Promise<void> {
        const operation = this.operation(repo);
        if (!operation) {
            return;
        }
        const title = operationTitle(operation);
        const items: OperationMenuItem[] = [{ label: `Continue ${title}`, run: () => this.continueOperation(repo) }];
        if (canSkip(operation)) {
            items.push({ label: 'Skip Commit', run: () => this.skipOperation(repo) });
        }
        items.push({ label: `Abort ${title}`, run: () => this.abortOperation(repo) });
        const picked = await this.quickInput.showQuickPick(items, { placeholder: `${title} in progress` });
        await picked?.run();
    }

    // -----------------------------------------------------------------------------------------------------

    protected operation(repo: string): RewriteOperation | undefined {
        const operation = this.repositories.getStatus(repo)?.operation;
        return isRewriteOperation(operation) ? operation : undefined;
    }

    protected async run(text: string, task: () => Promise<GitStoppedResult>): Promise<GitStoppedResult> {
        try {
            return await this.progress.withProgress(text, 'window', task);
        } catch (error) {
            return failure(error);
        }
    }

    /**
     * One notification per result. Conflicts: the merge module opens the conflicts dialog by itself when the
     * status gets conflicts; here only the next steps (Continue / Abort) are offered.
     */
    protected report(repo: string, title: string, result: GitStoppedResult, success: string): void {
        const actions = (choice: string | undefined): void => {
            const next = choice === 'Continue' ? this.continueOperation(repo) : choice === 'Abort' ? this.abortOperation(repo) : undefined;
            next?.catch(error => this.messages.error(`${title} failed: ${failure(error).error}`));
        };
        if (result.stopped === 'conflicts' || (!result.ok && result.conflicts && result.conflicts.length > 0)) {
            const count = result.conflicts?.length ?? 0;
            this.messages.warn(`${title} stopped: conflicts in ${plural(count, 'file')}. Resolve them, then Continue.`, 'Continue', 'Abort').then(actions);
            return;
        }
        if (result.stopped === 'edit') {
            const text = result.ok
                ? 'Rebase stopped for editing. Amend the commit or change files, then Continue.'
                : `${title} stopped: ${result.error ?? 'a step failed'}`;
            (result.ok ? this.messages.info(text, 'Continue', 'Abort') : this.messages.error(text, 'Continue', 'Abort')).then(actions);
            return;
        }
        if (result.ok) {
            this.messages.info(success);
        } else {
            this.messages.error(`${title} failed: ${result.error ?? 'unknown error'}`);
        }
    }
}

export function createRewriteUi(container: interfaces.Container): RewriteUi {
    return new RewriteUiImpl(container);
}
