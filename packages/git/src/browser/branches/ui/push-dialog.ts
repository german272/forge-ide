import { AbstractDialog, DialogError } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitBranches, GitCommitSummary, GitOperationResult, GitOutgoing, GitPushForce, GitRef, GitRepository } from '../../../common/git-protocol.js';
import { aheadBehindText, defaultPushTarget, relativeTime, validateBranchName } from '../branch-model.js';
import { confirm } from './dialogs.js';
import { element, listen, themePx } from './dom.js';
import { BranchesServices } from './services.js';
import { VirtualRows } from './virtual-rows.js';

const OUTGOING_DEBOUNCE_MS = 250;

export interface PushDialogResult {
    readonly result: GitOperationResult;
    /** Notification text on success: "Pushed 2 commits to origin/main". */
    readonly success: string;
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * Push (Ctrl+Shift+K): the outgoing commits of a local branch (virtualized), remote and target branch
 * (a branch that does not exist on the remote yet is marked «new»), Push and a separate Force Push (with
 * lease, after a confirmation). The upstream is set automatically when the branch has none. The dialog
 * stays open while pushing and resolves with the result.
 */
export class PushDialog extends AbstractDialog<PushDialogResult> {

    protected readonly branchSelect = element('select', 'forge-push-branch');
    protected readonly remoteSelect = element('select', 'forge-push-remote');
    protected readonly targetInput = element('input', 'theia-input forge-push-target');
    protected readonly newBadge = element('span', 'forge-push-new', 'new');
    protected readonly statusNode = element('div', 'forge-push-status');
    protected readonly commits: VirtualRows;
    protected readonly forceButton: HTMLButtonElement;
    protected readonly pushButton: HTMLButtonElement;
    protected readonly toDisposeOnClose = new DisposableCollection();

    protected branches: GitBranches | undefined;
    protected remotes: string[] = [];
    protected outgoing: GitOutgoing | undefined;
    protected outgoingError: string | undefined;
    protected outgoingTimer: number | undefined;
    protected outgoingGeneration = 0;
    protected busy = false;
    protected pushed: PushDialogResult | undefined;

    constructor(protected readonly services: BranchesServices, protected readonly repo: GitRepository, protected branch: string) {
        super({ title: `Push Commits to ${repo.name}`, maxWidth: 720 });
        this.addClass('forge-push-dialog');
        this.commits = new VirtualRows({
            className: 'forge-push-commits',
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderCommit(index),
            role: 'list',
            ariaLabel: 'Commits to push'
        });
        this.buildContent();
        this.appendCloseButton('Cancel');
        this.forceButton = this.appendButton('Force Push…', false);
        this.forceButton.classList.add('forge-push-force-button');
        this.forceButton.title = 'git push --force-with-lease: overwrites the remote branch unless someone else pushed to it meanwhile';
        this.pushButton = this.appendAcceptButton('Push');
        this.pushButton.classList.add('forge-push-button');
    }

    protected buildContent(): void {
        const target = element('div', 'forge-push-target-row');
        this.branchSelect.setAttribute('aria-label', 'Local branch');
        this.remoteSelect.setAttribute('aria-label', 'Remote');
        this.targetInput.type = 'text';
        this.targetInput.spellcheck = false;
        this.targetInput.setAttribute('aria-label', 'Target branch on the remote');
        this.newBadge.title = 'The branch does not exist on the remote yet: Push creates it';
        this.newBadge.hidden = true;
        target.append(this.branchSelect, element('span', 'forge-push-arrow', '→'), this.remoteSelect, element('span', 'forge-push-colon', ':'), this.targetInput, this.newBadge);
        this.contentNode.append(target, this.commits.node, this.statusNode);
        this.statusNode.textContent = 'Loading…';
    }

    /** Loads branches and remotes, then opens; undefined when cancelled. */
    async loadAndOpen(): Promise<PushDialogResult | undefined> {
        const server = this.services.server;
        const [branches, remotes] = await Promise.all([server.getBranches(this.repo.root), server.getRemotes(this.repo.root)]);
        this.branches = branches;
        this.remotes = remotes.map(remote => remote.name);
        this.fillBranches();
        this.fillRemotes();
        this.resetTarget();
        return this.open();
    }

    /** Only meaningful after a push: the dialog resolves with it itself (accept() pushes instead of resolving). */
    get value(): PushDialogResult {
        return this.pushed ?? { result: { ok: false, output: '', cancelled: true }, success: '' };
    }

    // ------------------------------------------------------------------ state

    protected get localRef(): GitRef | undefined {
        return this.branches?.local.find(ref => ref.name === this.branch);
    }

    protected fillBranches(): void {
        const local = this.branches?.local ?? [];
        const options = local.map(ref => {
            const sync = ref.upstream ? aheadBehindText(ref.ahead, undefined) : 'no upstream';
            const option = element('option', undefined, sync ? `${ref.name}  ${sync}` : ref.name);
            option.value = ref.name;
            option.selected = ref.name === this.branch;
            return option;
        });
        this.branchSelect.replaceChildren(...options);
    }

    protected fillRemotes(): void {
        this.remoteSelect.replaceChildren(...this.remotes.map(name => {
            const option = element('option', undefined, name);
            option.value = name;
            return option;
        }));
    }

    protected resetTarget(): void {
        const ref = this.localRef;
        const target = defaultPushTarget(this.branch, ref?.upstream, this.remotes);
        this.remoteSelect.value = target?.remote ?? '';
        this.targetInput.value = target?.remoteBranch ?? this.branch;
        this.scheduleOutgoing(0);
    }

    protected scheduleOutgoing(delay = OUTGOING_DEBOUNCE_MS): void {
        window.clearTimeout(this.outgoingTimer);
        this.outgoing = undefined;
        this.outgoingError = undefined;
        this.renderState();
        this.outgoingTimer = window.setTimeout(() => this.loadOutgoing(), delay);
    }

    protected loadOutgoing(): void {
        const remote = this.remoteSelect.value;
        const remoteBranch = this.targetInput.value.trim();
        const generation = ++this.outgoingGeneration;
        if (!remote || !remoteBranch || !this.localRef) {
            this.renderState();
            return;
        }
        this.services.server.getOutgoing({ repo: this.repo.root, branch: this.branch, remote, remoteBranch }).then(outgoing => {
            if (generation === this.outgoingGeneration) {
                this.outgoing = outgoing;
                this.renderState();
            }
        }, error => {
            if (generation === this.outgoingGeneration) {
                this.outgoingError = error instanceof Error ? error.message : String(error);
                this.renderState();
            }
        });
    }

    protected renderState(): void {
        const outgoing = this.outgoing;
        const commits = outgoing?.commits ?? [];
        this.commits.setCount(commits.length);
        this.commits.node.hidden = commits.length === 0;
        this.newBadge.hidden = !outgoing?.newBranch;
        if (this.busy) {
            this.statusNode.textContent = 'Pushing…';
        } else if (this.remotes.length === 0) {
            this.statusNode.textContent = 'No remotes are configured (git remote add <name> <url>).';
        } else if (this.outgoingError) {
            this.statusNode.textContent = `Cannot list the outgoing commits: ${this.outgoingError}`;
        } else if (!outgoing) {
            this.statusNode.textContent = 'Loading…';
        } else if (commits.length === 0) {
            this.statusNode.textContent = outgoing.newBranch ? 'No new commits: Push creates the branch on the remote.' : 'Nothing to push: the remote branch is up to date.';
        } else {
            const more = commits.length >= 500 ? ' (showing the newest 500)' : '';
            this.statusNode.textContent = `${plural(commits.length, 'commit')} to push${outgoing.newBranch ? ' to a new branch' : ''}${more}`;
        }
        this.update();
    }

    protected renderCommit(index: number): HTMLElement {
        const commit: GitCommitSummary | undefined = this.outgoing?.commits[index];
        const row = element('div', 'forge-push-commit');
        row.setAttribute('role', 'listitem');
        if (!commit) {
            return row;
        }
        row.dataset.oid = commit.oid;
        row.title = `${commit.oid}\n${commit.author}, ${new Date(commit.date).toLocaleString()}\n\n${commit.subject}`;
        row.append(
            element('span', 'forge-push-commit-oid', commit.shortOid),
            element('span', 'forge-push-commit-subject', commit.subject),
            element('span', 'forge-push-commit-author', commit.author),
            element('span', 'forge-push-commit-date', relativeTime(commit.date, Date.now()))
        );
        return row;
    }

    // ------------------------------------------------------------------ validation and push

    protected override isValid(): DialogError {
        if (this.busy) {
            return { message: '', result: false };
        }
        if (!this.localRef) {
            return 'Pick a local branch';
        }
        if (!this.remoteSelect.value) {
            return 'No remote to push to';
        }
        const nameError = validateBranchName(this.targetInput.value);
        if (nameError) {
            return nameError;
        }
        const outgoing = this.outgoing;
        if (!outgoing) {
            return { message: '', result: false };
        }
        if (outgoing.commits.length === 0 && !outgoing.newBranch) {
            return { message: '', result: false };
        }
        return '';
    }

    protected override setErrorMessage(error: DialogError): void {
        super.setErrorMessage(error);
        const remoteMissing = !this.remoteSelect.value || !this.localRef || !!validateBranchName(this.targetInput.value);
        this.forceButton.disabled = this.busy || remoteMissing || !this.outgoing || !!this.outgoing.newBranch;
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        listen(this.toDisposeOnClose, this.branchSelect, 'change', () => {
            this.branch = this.branchSelect.value;
            this.resetTarget();
        });
        listen(this.toDisposeOnClose, this.remoteSelect, 'change', () => this.scheduleOutgoing());
        listen(this.toDisposeOnClose, this.targetInput, 'input', () => this.scheduleOutgoing());
        this.addAction(this.forceButton, () => this.forcePush(), 'click');
        this.toDisposeOnDetach.push(this.toDisposeOnClose);
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.pushButton.focus();
    }

    protected override async accept(): Promise<void> {
        await this.push('none');
    }

    override close(): void {
        // A running push finishes and reports first.
        if (!this.busy) {
            super.close();
        }
    }

    protected async forcePush(): Promise<void> {
        if (this.busy || this.forceButton.disabled) {
            return;
        }
        const target = `${this.remoteSelect.value}/${this.targetInput.value.trim()}`;
        const ok = await confirm('Force Push',
            `Force push '${this.branch}' to '${target}'? Commits on '${target}' that are not in '${this.branch}' will be lost `
            + '(--force-with-lease refuses if someone else pushed there since your last fetch).', 'Force Push');
        if (ok) {
            await this.push('with-lease');
        }
    }

    protected async push(force: GitPushForce): Promise<void> {
        if (this.busy || !DialogError.getResult(this.isValid())) {
            return;
        }
        const remote = this.remoteSelect.value;
        const remoteBranch = this.targetInput.value.trim();
        const ref = this.localRef;
        const count = this.outgoing?.commits.length ?? 0;
        const newBranch = !!this.outgoing?.newBranch;
        this.busy = true;
        this.setControlsDisabled(true);
        this.renderState();
        let result: GitOperationResult;
        try {
            result = await this.services.server.push({
                repo: this.repo.root, branch: this.branch, remote, remoteBranch, force, setUpstream: !ref?.upstream
            });
        } catch (error) {
            result = { ok: false, output: '', error: error instanceof Error ? error.message : String(error) };
        }
        this.busy = false;
        const what = newBranch ? `new branch '${remote}/${remoteBranch}'` : `${remote}/${remoteBranch}`;
        const success = force === 'with-lease'
            ? `Force pushed '${this.branch}' to ${what}`
            : count > 0 ? `Pushed ${plural(count, 'commit')} to ${what}` : `Pushed ${what}`;
        this.pushed = { result, success };
        if (this.resolve) {
            this.resolve(this.pushed);
        }
        this.close();
    }

    protected setControlsDisabled(disabled: boolean): void {
        for (const control of [this.branchSelect, this.remoteSelect, this.targetInput, this.forceButton, this.pushButton]) {
            control.disabled = disabled;
        }
    }

    override dispose(): void {
        window.clearTimeout(this.outgoingTimer);
        this.commits.dispose();
        super.dispose();
    }
}
