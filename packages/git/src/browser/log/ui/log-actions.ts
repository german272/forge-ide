import { interfaces } from '@theia/core/shared/inversify';
import type { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { ForgeGitCommands } from '@forge/core';
import type { GitChange, GitOperationResult } from '../../../common/git-protocol.js';
import type { GitCommitActionArgs, GitOpenDiffArgs } from '../../git-frontend-api.js';
import { ResultMessage, resultMessage, validateBranchName } from '../../branches/branch-model.js';
import { NewBranchDialog, promptText } from '../../branches/ui/dialogs.js';
import type { LogActions } from '../log-api.js';
import { LogServices, logServices } from './log-services.js';

const KIND_LETTERS: Readonly<Record<GitChange['kind'], string>> = {
    modified: 'M', added: 'A', deleted: 'D', renamed: 'R', copied: 'C', typechange: 'T', untracked: 'U', conflict: '!'
};

interface ChangeItem extends QuickPickItem {
    readonly change: GitChange;
}

function shortOid(oid: string): string {
    return oid.substring(0, 8);
}

function failure(error: unknown): GitOperationResult {
    return { ok: false, output: '', error: error instanceof Error ? error.message : String(error) };
}

/** A git ref name: same rules as branches (no spaces, `..`, `~^:?*[\`, leading `-`, trailing `.lock`…). */
export function validateTagName(name: string, existing: readonly string[] = []): string {
    const value = name.trim();
    if (!value) {
        return 'Enter a tag name';
    }
    if (validateBranchName(value)) {
        return `'${value}' is not a valid tag name`;
    }
    return existing.includes(value) ? `Tag '${value}' already exists` : '';
}

/** The Log's own commit actions; each reports its outcome as a notification. */
export class LogActionsImpl implements LogActions {

    constructor(protected readonly services: LogServices) { }

    protected report(message: ResultMessage): void {
        const { messages } = this.services;
        if (message.severity === 'error') {
            messages.error(message.text);
        } else if (message.severity === 'warning') {
            messages.warn(message.text);
        } else {
            messages.info(message.text);
        }
    }

    protected async run(title: string, progress: string, task: () => Promise<GitOperationResult>, success: string): Promise<boolean> {
        let result: GitOperationResult;
        try {
            result = await this.services.progress.withProgress(progress, 'window', task);
        } catch (error) {
            result = failure(error);
        }
        this.report(resultMessage(title, result, success));
        return result.ok;
    }

    async checkoutRevision(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        await this.run(`Checkout ${shortOid(oid)}`, `Checking out ${shortOid(oid)}…`,
            () => this.services.server.checkout({ repo: args.repo, ref: oid }), `Checked out ${shortOid(oid)} (detached HEAD)`);
    }

    async newBranch(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        let existing: string[] = [];
        try {
            existing = (await this.services.server.getBranches(args.repo)).local.map(ref => ref.name);
        } catch {
            // Validated by git then.
        }
        const value = await new NewBranchDialog(`New Branch from ${shortOid(oid)}`, name => validateBranchName(name, existing)).open();
        if (!value) {
            return;
        }
        await this.run(`New branch '${value.name}'`, `Creating branch '${value.name}'…`,
            () => this.services.server.createBranch(args.repo, value.name, oid, value.checkout),
            value.checkout ? `Created and checked out branch '${value.name}'` : `Created branch '${value.name}'`);
    }

    async newTag(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        const name = await promptText({
            title: `New Tag on ${shortOid(oid)}`, label: 'Tag name', placeholder: 'Tag name', ok: 'Create',
            validate: value => validateTagName(value)
        });
        if (!name) {
            return;
        }
        await this.run(`New tag '${name}'`, `Creating tag '${name}'…`,
            () => this.services.server.createTag(args.repo, name, oid), `Created tag '${name}' on ${shortOid(oid)}`);
    }

    /** The files that differ between the commit and the working tree; the picked one opens in a diff. */
    async compareWithLocal(args: GitCommitActionArgs): Promise<void> {
        const oid = args.oids[0];
        const title = `Compare ${shortOid(oid)} with Local`;
        let changes: readonly GitChange[];
        try {
            changes = await this.services.progress.withProgress('Comparing…', 'window', () => this.services.server.getChanges(args.repo, oid, 'working'));
        } catch (error) {
            this.report(resultMessage(title, failure(error), ''));
            return;
        }
        if (changes.length === 0) {
            this.services.messages.info(`${title}: no differences`);
            return;
        }
        const items: ChangeItem[] = changes.map(change => {
            const slash = change.path.lastIndexOf('/');
            return {
                label: change.path.substring(slash + 1),
                description: `${KIND_LETTERS[change.kind]}  ${slash > 0 ? change.path.substring(0, slash) : ''}`,
                change
            };
        });
        const picked = await this.services.quickInput.showQuickPick(items, {
            title: `${title} — ${changes.length} file${changes.length === 1 ? '' : 's'}`,
            placeholder: 'Pick a file to show its diff',
            matchOnDescription: true
        });
        if (!picked) {
            return;
        }
        const diff: GitOpenDiffArgs = {
            repo: args.repo, path: picked.change.path, origPath: picked.change.origPath, left: oid, right: 'working', selectHunks: false
        };
        await this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, diff);
    }

    async copyRevision(args: GitCommitActionArgs): Promise<void> {
        await this.services.clipboard.writeText(args.oids.join(' '));
    }
}

export function createLogActions(container: interfaces.Container): LogActions {
    return new LogActionsImpl(logServices(container));
}
