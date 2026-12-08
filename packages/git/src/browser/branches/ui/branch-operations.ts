import type { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { ForgeGitCommands } from '@forge/core';
import type { GitChange, GitOperationResult, GitRef, GitRepository } from '../../../common/git-protocol.js';
import type { GitOpenDiffArgs, GitPushDialogArgs } from '../../git-frontend-api.js';
import {
    combineMessages, pullSuccessText, ResultMessage, resultMessage, splitRemoteRef, validateBranchName
} from '../branch-model.js';
import { confirm, NewBranchDialog, promptText, PullDialog } from './dialogs.js';
import { BranchesServices } from './services.js';

type ProgressLocation = 'notification' | 'window';

const KIND_LETTERS: Readonly<Record<GitChange['kind'], string>> = {
    modified: 'M', added: 'A', deleted: 'D', renamed: 'R', copied: 'C', typechange: 'T', untracked: 'U', conflict: '!'
};

interface ChangeItem extends QuickPickItem {
    readonly change: GitChange;
}

function failure(error: unknown): GitOperationResult {
    return { ok: false, output: '', error: error instanceof Error ? error.message : String(error) };
}

/**
 * Branch operations of the popup and the commands: each runs one GitServer call with a progress
 * indicator and reports the outcome as a notification (conflicts → a warning listing the files; the
 * conflicts dialog is stage 6).
 */
export class BranchOperations {

    constructor(protected readonly services: BranchesServices) { }

    // ------------------------------------------------------------------ helpers

    report(message: ResultMessage): void {
        const { messages } = this.services;
        switch (message.severity) {
            case 'error':
                messages.error(message.text);
                break;
            case 'warning':
                messages.warn(message.text);
                break;
            default:
                messages.info(message.text);
        }
    }

    protected async execute(progress: string, location: ProgressLocation, task: () => Promise<GitOperationResult>): Promise<GitOperationResult> {
        try {
            return await this.services.progress.withProgress(progress, location, task);
        } catch (error) {
            return failure(error);
        }
    }

    /** Runs, reports, returns whether it succeeded. */
    protected async run(title: string, progress: string, location: ProgressLocation, task: () => Promise<GitOperationResult>, success: string): Promise<boolean> {
        const result = await this.execute(progress, location, task);
        this.report(resultMessage(title, result, success));
        return result.ok;
    }

    protected async localBranchNames(repo: string): Promise<string[]> {
        try {
            const branches = await this.services.server.getBranches(repo);
            return branches.local.map(ref => ref.name);
        } catch {
            return [];
        }
    }

    protected async remoteNames(repo: string): Promise<string[]> {
        try {
            return (await this.services.server.getRemotes(repo)).map(remote => remote.name);
        } catch {
            return [];
        }
    }

    protected currentBranch(repo: string): string | undefined {
        const status = this.services.repositories.getStatus(repo);
        return status && !status.branch.detached ? status.branch.head : undefined;
    }

    // ------------------------------------------------------------------ checkout / create / rename / delete

    async checkout(repo: string, ref: GitRef): Promise<void> {
        // A remote branch is checked out as a new local branch tracking it (the backend creates it).
        const local = ref.type === 'remote' ? ref.name.substring(ref.name.indexOf('/') + 1) : ref.name;
        await this.run(`Checkout '${ref.name}'`, `Checking out '${ref.name}'…`, 'window',
            () => this.services.server.checkout({ repo, ref: ref.name }), `Checked out '${local}'`);
    }

    async checkoutRevision(repo: string): Promise<void> {
        const revision = await promptText({
            title: 'Checkout Tag or Revision', label: 'Tag, commit id or ref', ok: 'Checkout',
            validate: value => (value.trim() ? '' : 'Enter a tag, a commit id or a ref')
        });
        if (!revision) {
            return;
        }
        await this.run(`Checkout '${revision}'`, `Checking out '${revision}'…`, 'window',
            () => this.services.server.checkout({ repo, ref: revision }), `Checked out '${revision}'`);
    }

    /** New Branch… (from HEAD) or New Branch from 'x'… */
    async newBranch(repo: string, startPoint?: GitRef, knownNames?: readonly string[]): Promise<void> {
        const existing = knownNames ?? await this.localBranchNames(repo);
        const from = startPoint?.name;
        const suggested = startPoint?.type === 'remote' ? from?.substring(from.indexOf('/') + 1) ?? '' : '';
        const dialog = new NewBranchDialog(from ? `New Branch from '${from}'` : 'New Branch', name => validateBranchName(name, existing), suggested);
        const value = await dialog.open();
        if (!value) {
            return;
        }
        const { name, checkout } = value;
        await this.run(`New branch '${name}'`, `Creating branch '${name}'…`, 'window',
            () => this.services.server.createBranch(repo, name, from ?? 'HEAD', checkout),
            checkout ? `Created and checked out branch '${name}'` : `Created branch '${name}'`);
    }

    async rename(repo: string, ref: GitRef, knownNames?: readonly string[]): Promise<void> {
        const existing = (knownNames ?? await this.localBranchNames(repo)).filter(name => name !== ref.name);
        const name = await promptText({
            title: `Rename Branch '${ref.name}'`, label: 'New name', initialValue: ref.name, ok: 'Rename',
            validate: value => (value.trim() === ref.name ? 'Enter a different name' : validateBranchName(value, existing))
        });
        if (!name || name === ref.name) {
            return;
        }
        await this.run(`Rename '${ref.name}'`, `Renaming '${ref.name}'…`, 'window',
            () => this.services.server.renameBranch(repo, ref.name, name), `Renamed '${ref.name}' to '${name}'`);
    }

    async delete(repo: string, ref: GitRef): Promise<void> {
        const server = this.services.server;
        if (ref.type === 'remote') {
            const ok = await confirm('Delete Remote Branch',
                `Delete the branch '${ref.name}' on the remote? It is removed for everyone who uses this remote.`, 'Delete');
            if (ok) {
                await this.run(`Delete '${ref.name}'`, `Deleting '${ref.name}' on the remote…`, 'notification',
                    () => server.deleteBranch(repo, ref.name, { force: false, remote: true }), `Deleted remote branch '${ref.name}'`);
            }
            return;
        }
        if (!await confirm('Delete Branch', `Delete the local branch '${ref.name}'?`, 'Delete')) {
            return;
        }
        const result = await this.execute(`Deleting '${ref.name}'…`, 'window', () => server.deleteBranch(repo, ref.name, { force: false }));
        if (!result.ok && /not fully merged/i.test(`${result.error ?? ''}\n${result.output}`)) {
            const force = await confirm('Branch Not Fully Merged',
                `The branch '${ref.name}' has commits that are not merged into the current branch or its upstream. Delete it anyway? Those commits will be lost.`,
                'Delete Anyway');
            if (force) {
                await this.run(`Delete '${ref.name}'`, `Deleting '${ref.name}'…`, 'window',
                    () => server.deleteBranch(repo, ref.name, { force: true }), `Deleted branch '${ref.name}'`);
            }
            return;
        }
        this.report(resultMessage(`Delete '${ref.name}'`, result, `Deleted branch '${ref.name}'`));
    }

    // ------------------------------------------------------------------ merge / rebase

    async merge(repo: string, ref: GitRef): Promise<void> {
        const head = this.currentBranch(repo) ?? 'HEAD';
        await this.run(`Merge '${ref.name}' into '${head}'`, `Merging '${ref.name}'…`, 'notification',
            () => this.services.server.merge(repo, ref.name), `Merged '${ref.name}' into '${head}'`);
    }

    async rebase(repo: string, ref: GitRef): Promise<void> {
        const head = this.currentBranch(repo) ?? 'HEAD';
        await this.run(`Rebase '${head}' onto '${ref.name}'`, `Rebasing '${head}' onto '${ref.name}'…`, 'notification',
            () => this.services.server.rebase(repo, ref.name), `Rebased '${head}' onto '${ref.name}'`);
    }

    // ------------------------------------------------------------------ compare

    protected async changedFiles(repo: string, ref: GitRef, withWorkingTree: boolean): Promise<GitChange[]> {
        const server = this.services.server;
        const [incoming, outgoing] = await Promise.all([server.diffRefs(repo, 'HEAD', ref.name), server.diffRefs(repo, ref.name, 'HEAD')]);
        const byPath = new Map<string, GitChange>();
        for (const change of [...incoming, ...outgoing]) {
            if (!byPath.has(change.path)) {
                byPath.set(change.path, change);
            }
        }
        if (withWorkingTree) {
            for (const change of this.services.repositories.getStatus(repo)?.changes ?? []) {
                if (!byPath.has(change.path)) {
                    byPath.set(change.path, change);
                }
            }
        }
        return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    }

    /** Compare with current: the files that differ between the branch and HEAD; a pick opens the diff. */
    async compare(repo: string, ref: GitRef): Promise<void> {
        const head = this.currentBranch(repo) ?? 'HEAD';
        await this.pickAndDiff(repo, ref, false, `Compare '${ref.name}' with '${head}'`, 'HEAD');
    }

    /** Show diff with working tree: the files that differ between the branch and the working tree. */
    async diffWithWorkingTree(repo: string, ref: GitRef): Promise<void> {
        await this.pickAndDiff(repo, ref, true, `Diff '${ref.name}' with the working tree`, 'working');
    }

    protected async pickAndDiff(repo: string, ref: GitRef, withWorkingTree: boolean, title: string, right: 'working' | 'HEAD'): Promise<void> {
        let changes: GitChange[];
        try {
            changes = await this.services.progress.withProgress('Comparing…', 'window', () => this.changedFiles(repo, ref, withWorkingTree));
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
        const args: GitOpenDiffArgs = {
            repo,
            path: picked.change.path,
            origPath: picked.change.origPath,
            left: ref.name,
            right,
            selectHunks: false
        };
        await this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, args);
    }

    // ------------------------------------------------------------------ push / pull / fetch

    async push(repo: string, branch: string): Promise<void> {
        const args: GitPushDialogArgs = { repo, branch };
        await this.services.commands.executeCommand(ForgeGitCommands.PUSH, args);
    }

    /** Pull… from the popup: the upstream into the current branch, or a remote branch into it; mode can be switched. */
    async pullWithDialog(repo: string, ref?: GitRef): Promise<void> {
        const status = this.services.repositories.getStatus(repo);
        const head = this.currentBranch(repo);
        if (!head) {
            this.services.messages.warn('Pull: HEAD is detached. Check out a branch first.');
            return;
        }
        let remote: string | undefined;
        let remoteBranch: string | undefined;
        let source = status?.branch.upstream;
        if (ref?.type === 'remote') {
            const split = splitRemoteRef(ref.name, await this.remoteNames(repo));
            if (!split) {
                this.services.messages.error(`Pull: cannot tell the remote of '${ref.name}'`);
                return;
            }
            remote = split.remote;
            remoteBranch = split.branch;
            source = ref.name;
        }
        if (!source) {
            this.services.messages.warn(`Pull: '${head}' has no upstream branch. Push it first or pull a remote branch from the branches popup.`);
            return;
        }
        const value = await new PullDialog(`Pull '${source}' into '${head}'`, this.services.pullMode).open();
        if (!value) {
            return;
        }
        const behind = source === status?.branch.upstream ? status.branch.behind : undefined;
        await this.pull(repo, value.mode, remote, remoteBranch, behind);
    }

    async pull(repo: string, mode: 'merge' | 'rebase', remote?: string, remoteBranch?: string, behindBefore?: number): Promise<void> {
        const result = await this.execute('Pulling…', 'notification', () => this.services.server.pull({ repo, mode, remote, remoteBranch }));
        this.report(resultMessage('Pull', result, pullSuccessText(result.output, behindBefore)));
    }

    /** Update Project (Ctrl+T): pull every repository with the preferred mode. */
    async updateProject(repositories: readonly GitRepository[]): Promise<void> {
        if (repositories.length === 0) {
            this.services.messages.info('Update Project: the project is not under Git');
            return;
        }
        const mode = this.services.pullMode;
        const messages: { repo: string; message: ResultMessage }[] = [];
        await this.services.progress.withProgress('Updating project…', 'notification', async () => {
            for (const repo of repositories) {
                const status = this.services.repositories.getStatus(repo.root);
                if (status && (status.branch.detached || !status.branch.upstream)) {
                    messages.push({
                        repo: repo.name,
                        message: { severity: 'info', text: status.branch.detached ? 'skipped: HEAD is detached' : `skipped: '${status.branch.head ?? 'HEAD'}' has no upstream` }
                    });
                    continue;
                }
                let result: GitOperationResult;
                try {
                    result = await this.services.server.pull({ repo: repo.root, mode });
                } catch (error) {
                    result = failure(error);
                }
                messages.push({ repo: repo.name, message: resultMessage('Update', result, pullSuccessText(result.output, status?.branch.behind)) });
            }
        });
        this.report(combineMessages(messages));
    }

    async fetch(repositories: readonly GitRepository[]): Promise<void> {
        if (repositories.length === 0) {
            return;
        }
        const messages: { repo: string; message: ResultMessage }[] = [];
        await this.services.progress.withProgress('Fetching…', 'window', async () => {
            await Promise.all(repositories.map(async repo => {
                let result: GitOperationResult;
                try {
                    result = await this.services.server.fetch(repo.root);
                } catch (error) {
                    result = failure(error);
                }
                messages.push({ repo: repo.name, message: resultMessage('Fetch', result, 'Fetched') });
            }));
        });
        this.report(combineMessages(messages));
    }
}
