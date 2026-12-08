import { AbstractDialog } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitConflictFile, GitConflicts, GitConflictSideState } from '../../../common/git-advanced-protocol.js';
import type { GitOperation } from '../../../common/git-protocol.js';
import type { GitRepositories } from '../../git-frontend-api.js';
import { button, element, listen, themePx } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';

/** How the dialog was left: open the merge of a file, continue the operation, or just closed. */
export type ConflictsOutcome =
    | { readonly kind: 'merge'; readonly path: string }
    | { readonly kind: 'continue' };

export interface ConflictsDialogServices {
    readonly repositories: GitRepositories;
    /** Shows an error notification. */
    error(message: string): void;
}

const STATE_LABEL: Record<GitConflictSideState, string> = { modified: 'Modified', added: 'Added', deleted: 'Deleted' };
const REFRESH_DELAY = 150;

const OPERATION_TEXT: Record<GitOperation, string> = {
    merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', bisect: 'Bisect'
};

/** Merge… needs text on both sides; deletions and binaries are resolved with Accept Yours / Theirs. */
export function canMergeFile(file: GitConflictFile): boolean {
    return !file.binary && file.ours !== 'deleted' && file.theirs !== 'deleted';
}

/**
 * «Conflicts» dialog (WebStorm): the conflicted files of a repository with what each side did, Accept
 * Yours / Accept Theirs for the selected files (multi-select), Merge… for one file; refreshes while files
 * get resolved; when nothing is left, offers Continue (finishes the merge / rebase / cherry-pick).
 */
export class ConflictsDialog extends AbstractDialog<ConflictsOutcome | undefined> {

    protected outcome: ConflictsOutcome | undefined;
    protected conflicts: GitConflicts | undefined;
    protected files: readonly GitConflictFile[] = [];
    protected readonly selected = new Set<string>();
    protected anchor: string | undefined;
    protected busy = false;
    protected refreshTimer: number | undefined;
    protected refreshing: Promise<void> | undefined;
    protected refreshAgain = false;
    protected readonly toDisposeOnClose = new DisposableCollection();

    protected readonly description = element('div', 'forge-merge-conflicts-description');
    protected readonly header = element('div', 'forge-merge-conflicts-row forge-merge-conflicts-header');
    protected readonly list: VirtualRows;
    protected readonly empty = element('div', 'forge-merge-conflicts-empty');
    protected readonly acceptYoursButton = button('theia-button secondary forge-merge-conflicts-button', 'Accept Yours');
    protected readonly acceptTheirsButton = button('theia-button secondary forge-merge-conflicts-button', 'Accept Theirs');
    protected readonly mergeButton = button('theia-button forge-merge-conflicts-button', 'Merge…');
    protected readonly continueButton: HTMLButtonElement;

    constructor(readonly repo: string, protected readonly services: ConflictsDialogServices) {
        super({ title: 'Conflicts', maxWidth: 820 });
        this.addClass('forge-merge-conflicts-dialog');
        this.node.dataset.forgeMergeConflicts = repo;
        this.list = new VirtualRows({
            className: 'forge-merge-conflicts-list',
            rowHeight: themePx('--forge-row-height', 24),
            role: 'listbox',
            ariaLabel: 'Conflicted files',
            renderRow: index => this.renderRow(index)
        });
        this.list.node.setAttribute('aria-multiselectable', 'true');
        this.list.node.tabIndex = 0;
        this.acceptYoursButton.dataset.forgeMergeAction = 'accept-yours';
        this.acceptTheirsButton.dataset.forgeMergeAction = 'accept-theirs';
        this.mergeButton.dataset.forgeMergeAction = 'merge';
        const table = element('div', 'forge-merge-conflicts-table');
        table.append(this.header, this.list.node, this.empty);
        const actions = element('div', 'forge-merge-conflicts-actions');
        actions.append(this.acceptYoursButton, this.acceptTheirsButton, this.mergeButton);
        const body = element('div', 'forge-merge-conflicts-body');
        body.append(table, actions);
        this.contentNode.append(this.description, body);
        this.continueButton = this.appendButton('Continue', true);
        this.continueButton.dataset.forgeMergeAction = 'continue';
        this.appendCloseButton('Close');
        this.render();
    }

    get value(): ConflictsOutcome | undefined {
        return this.outcome;
    }

    /** Re-reads the conflicts (debounced; also on every status change of the repository). */
    scheduleRefresh(delay = REFRESH_DELAY): void {
        window.clearTimeout(this.refreshTimer);
        this.refreshTimer = window.setTimeout(() => {
            this.refresh().catch(error => console.error('Forge: could not read the conflicts', error));
        }, delay);
    }

    async refresh(): Promise<void> {
        if (this.refreshing) {
            this.refreshAgain = true;
            return this.refreshing;
        }
        this.refreshing = (async () => {
            do {
                this.refreshAgain = false;
                const conflicts = await this.services.repositories.server.getConflicts(this.repo);
                if (this.isDisposed) {
                    return;
                }
                this.conflicts = conflicts;
                this.files = conflicts.files;
                const paths = new Set(this.files.map(f => f.path));
                for (const path of [...this.selected]) {
                    if (!paths.has(path)) {
                        this.selected.delete(path);
                    }
                }
                if (this.selected.size === 0 && this.files.length > 0) {
                    this.selected.add(this.files[0].path);
                    this.anchor = this.files[0].path;
                }
                this.render();
            } while (this.refreshAgain);
        })().finally(() => {
            this.refreshing = undefined;
        });
        return this.refreshing;
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.addAction(this.acceptYoursButton, () => this.acceptSide('ours'), 'click');
        this.addAction(this.acceptTheirsButton, () => this.acceptSide('theirs'), 'click');
        this.addAction(this.mergeButton, () => this.mergeSelected(), 'click');
        this.addAction(this.continueButton, () => this.finish({ kind: 'continue' }), 'click');
        listen(this.toDisposeOnClose, this.list.node, 'keydown', event => this.handleListKey(event));
        this.toDisposeOnClose.push(this.services.repositories.onDidChangeStatus(status => {
            if (status.repo === this.repo) {
                this.scheduleRefresh();
            }
        }));
        this.scheduleRefresh(0);
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.list.node.focus();
    }

    override dispose(): void {
        window.clearTimeout(this.refreshTimer);
        this.toDisposeOnClose.dispose();
        this.list.dispose();
        super.dispose();
    }

    protected override handleEnter(event: KeyboardEvent): boolean | void {
        if (event.target instanceof HTMLButtonElement) {
            return false;
        }
        if (this.files.length === 0) {
            if (!this.continueButton.hidden) {
                this.finish({ kind: 'continue' });
            }
            return true;
        }
        this.mergeSelected();
        return true;
    }

    protected finish(outcome: ConflictsOutcome): void {
        this.outcome = outcome;
        this.accept().catch(error => console.error('Forge: conflicts dialog', error));
    }

    protected get selectedFiles(): GitConflictFile[] {
        return this.files.filter(file => this.selected.has(file.path));
    }

    protected mergeSelected(): void {
        const files = this.selectedFiles;
        if (this.busy || files.length !== 1 || !canMergeFile(files[0])) {
            return;
        }
        this.finish({ kind: 'merge', path: files[0].path });
    }

    protected async acceptSide(side: 'ours' | 'theirs'): Promise<void> {
        const files = this.selectedFiles;
        if (this.busy || files.length === 0) {
            return;
        }
        this.busy = true;
        this.render();
        try {
            const result = await this.services.repositories.server.acceptConflictSide(this.repo, files.map(f => f.path), side);
            if (!result.ok) {
                this.services.error(`${side === 'ours' ? 'Accept Yours' : 'Accept Theirs'} failed: ${result.error || result.output}`);
            }
        } finally {
            this.busy = false;
        }
        await this.refresh();
    }

    protected render(): void {
        const conflicts = this.conflicts;
        const oursLabel = conflicts?.oursLabel ?? '';
        const theirsLabel = conflicts?.theirsLabel ?? '';
        const operation = conflicts?.operation;
        this.description.textContent = conflicts === undefined
            ? 'Loading conflicts…'
            : this.files.length > 0
                ? operation ? `${OPERATION_TEXT[operation]} stopped with conflicts in ${this.files.length === 1 ? '1 file' : `${this.files.length} files`}.` : 'Conflicted files:'
                : 'All conflicts have been resolved.';
        this.header.replaceChildren(
            element('span', 'forge-merge-conflicts-name', 'Name'),
            element('span', 'forge-merge-conflicts-side', oursLabel ? `Yours (${oursLabel})` : 'Yours'),
            element('span', 'forge-merge-conflicts-side', theirsLabel ? `Theirs (${theirsLabel})` : 'Theirs')
        );
        const hasFiles = this.files.length > 0;
        this.header.hidden = !hasFiles;
        this.list.node.hidden = !hasFiles;
        this.empty.hidden = hasFiles || conflicts === undefined;
        this.empty.textContent = operation && operation !== 'bisect'
            ? `Continue to finish the ${OPERATION_TEXT[operation].toLowerCase()}.`
            : 'Nothing left to resolve.';
        this.list.setCount(this.files.length);
        const selected = this.selectedFiles;
        this.acceptYoursButton.disabled = this.busy || selected.length === 0;
        this.acceptTheirsButton.disabled = this.busy || selected.length === 0;
        this.mergeButton.disabled = this.busy || selected.length !== 1 || !canMergeFile(selected[0]);
        this.mergeButton.title = selected.length === 1 && !canMergeFile(selected[0])
            ? 'Binary files and deletions are resolved with Accept Yours or Accept Theirs'
            : 'Merge the selected file in the three-pane editor';
        this.continueButton.hidden = hasFiles || conflicts === undefined || !operation || operation === 'bisect';
        this.node.dataset.forgeMergeConflictCount = String(conflicts === undefined ? -1 : this.files.length);
    }

    protected renderRow(index: number): HTMLElement {
        const file = this.files[index];
        const row = element('div', 'forge-merge-conflicts-row forge-merge-conflicts-file');
        if (!file) {
            return row;
        }
        const selected = this.selected.has(file.path);
        row.classList.toggle('selected', selected);
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(selected));
        row.dataset.path = file.path;
        const slash = file.path.lastIndexOf('/');
        const name = element('span', 'forge-merge-conflicts-name');
        name.append(element('span', 'forge-merge-conflicts-file-name', file.path.substring(slash + 1)));
        if (slash > 0) {
            name.append(element('span', 'forge-merge-conflicts-file-dir', file.path.substring(0, slash)));
        }
        name.title = file.path + (file.binary ? ' (binary)' : '');
        row.append(
            name,
            element('span', `forge-merge-conflicts-side forge-merge-state-${file.ours}`, STATE_LABEL[file.ours]),
            element('span', `forge-merge-conflicts-side forge-merge-state-${file.theirs}`, STATE_LABEL[file.theirs])
        );
        row.addEventListener('mousedown', event => this.select(file.path, event));
        row.addEventListener('dblclick', () => this.mergeSelected());
        return row;
    }

    protected select(path: string, event: MouseEvent | KeyboardEvent): void {
        const index = this.files.findIndex(f => f.path === path);
        if (index < 0) {
            return;
        }
        if (event.shiftKey && this.anchor !== undefined) {
            const anchorIndex = Math.max(0, this.files.findIndex(f => f.path === this.anchor));
            this.selected.clear();
            for (let i = Math.min(anchorIndex, index); i <= Math.max(anchorIndex, index); i++) {
                this.selected.add(this.files[i].path);
            }
        } else if (event.metaKey || event.ctrlKey) {
            if (this.selected.has(path)) {
                this.selected.delete(path);
            } else {
                this.selected.add(path);
            }
            this.anchor = path;
        } else {
            this.selected.clear();
            this.selected.add(path);
            this.anchor = path;
        }
        this.list.scrollToIndex(index);
        this.render();
    }

    protected handleListKey(event: KeyboardEvent): void {
        if (this.files.length === 0) {
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const current = this.files.findIndex(f => f.path === (this.anchor ?? ''));
            const next = Math.max(0, Math.min(this.files.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
            this.select(this.files[next].path, event);
            event.preventDefault();
        } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
            this.files.forEach(f => this.selected.add(f.path));
            this.render();
            event.preventDefault();
        }
    }
}
