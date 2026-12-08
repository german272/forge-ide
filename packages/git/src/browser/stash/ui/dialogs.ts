import { AbstractDialog, DialogError, DialogMode } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import type { GitShelf, GitStashEntry } from '../../../common/git-advanced-protocol.js';
import type { GitChangeKind } from '../../../common/git-protocol.js';
import { element } from '../../branches/ui/dom.js';
import { formatEntryDate } from '../shelf-query.js';
import { CheckList, SelectableList } from './lists.js';

/** Label cells of a changed file: kind-coloured name, then the folder (muted). */
export function fileCells(path: string, kind: GitChangeKind, extra?: string): HTMLElement[] {
    const slash = path.lastIndexOf('/');
    const name = element('span', `forge-stash-file-name forge-stash-kind-${kind}`, slash >= 0 ? path.substring(slash + 1) : path);
    const cells: HTMLElement[] = [name];
    if (slash >= 0) {
        cells.push(element('span', 'forge-stash-muted', path.substring(0, slash)));
    }
    if (extra) {
        cells.push(element('span', 'forge-stash-muted', extra));
    }
    return cells;
}

function checkbox(label: string, field: string, checked: boolean): { readonly row: HTMLLabelElement; readonly input: HTMLInputElement } {
    const input = element('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.dataset.field = field;
    const row = element('label', 'forge-stash-dialog-check');
    row.append(input, element('span', undefined, label));
    return { row, input };
}

function textInput(placeholder: string, field: string, value = ''): HTMLInputElement {
    const input = element('input', 'theia-input forge-stash-dialog-input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.value = value;
    input.spellcheck = false;
    input.dataset.field = field;
    input.setAttribute('aria-label', placeholder);
    return input;
}

export interface RepoChoice {
    readonly root: string;
    readonly name: string;
}

function repoSelect(repos: readonly RepoChoice[], selected: string | undefined): HTMLSelectElement | undefined {
    if (repos.length < 2) {
        return undefined;
    }
    const select = element('select', 'theia-select forge-stash-dialog-repo');
    select.setAttribute('aria-label', 'Repository');
    for (const repo of repos) {
        const option = element('option', undefined, repo.name);
        option.value = repo.root;
        option.selected = repo.root === selected;
        select.append(option);
    }
    return select;
}

// ----------------------------------------------------------------------------------------------- Stash

export interface StashDialogValue {
    readonly repo: string;
    readonly message: string;
    readonly includeUntracked: boolean;
    readonly keepIndex: boolean;
}

/** «Stash Changes»: repository (several only), message, «Include untracked», «Keep index». */
export class StashDialog extends AbstractDialog<StashDialogValue> {

    protected readonly repo: HTMLSelectElement | undefined;
    protected readonly message = textInput('Message', 'message');
    protected readonly untracked = checkbox('Include untracked files', 'include-untracked', false);
    protected readonly keepIndex = checkbox('Keep index', 'keep-index', false);

    constructor(protected readonly repos: readonly RepoChoice[], defaultRepo: string) {
        super({ title: 'Stash Changes', maxWidth: 520 });
        this.addClass('forge-stash-dialog');
        this.repo = repoSelect(repos, defaultRepo);
        if (this.repo) {
            this.contentNode.append(this.repo);
        }
        this.contentNode.append(this.message, this.untracked.row, this.keepIndex.row);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Create Stash');
    }

    get value(): StashDialogValue {
        return {
            repo: this.repo?.value ?? this.repos[0]?.root ?? '',
            message: this.message.value.trim(),
            includeUntracked: this.untracked.input.checked,
            keepIndex: this.keepIndex.input.checked
        };
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.message.focus();
    }
}

// --------------------------------------------------------------------------------------------- Unstash

export interface UnstashDialogValue {
    readonly repo: string;
    readonly entry: GitStashEntry;
    readonly pop: boolean;
    readonly reinstateIndex: boolean;
    /** Unstash onto this new branch. */
    readonly branch?: string;
}

/** «Unstash Changes»: the stashes of a repository, «Pop stash», «Reinstate index», «As new branch». */
export class UnstashDialog extends AbstractDialog<UnstashDialogValue | undefined> {

    protected readonly repo: HTMLSelectElement | undefined;
    protected readonly list: SelectableList<GitStashEntry>;
    protected readonly pop = checkbox('Pop stash', 'pop', false);
    protected readonly reinstateIndex = checkbox('Reinstate index', 'reinstate-index', false);
    protected readonly branch = textInput('As new branch (optional)', 'branch');
    protected currentRepo: string;

    constructor(
        repos: readonly RepoChoice[],
        defaultRepo: string,
        protected readonly loadStashes: (repo: string) => Promise<GitStashEntry[]>,
        protected readonly preselect?: string
    ) {
        super({ title: 'Unstash Changes', maxWidth: 640 });
        this.addClass('forge-unstash-dialog');
        this.currentRepo = defaultRepo;
        this.repo = repoSelect(repos, defaultRepo);
        this.list = new SelectableList<GitStashEntry>({
            className: 'forge-unstash-list',
            ariaLabel: 'Stashes',
            key: entry => entry.oid,
            render: entry => [
                element('span', 'forge-stash-ref', entry.ref),
                element('span', 'forge-stash-message', entry.message),
                element('span', 'forge-stash-muted', [entry.branch, formatEntryDate(entry.date)].filter(Boolean).join(' · '))
            ],
            onSelectionChange: () => this.update(),
            onOpen: () => this.accept().catch(error => console.error('Forge: unstash dialog', error))
        });
        this.toDispose.push(this.list);
        if (this.repo) {
            const select = this.repo;
            this.contentNode.append(select);
            select.addEventListener('change', () => {
                this.currentRepo = select.value;
                this.reload().catch(error => console.error('Forge: could not list the stashes', error));
            });
        }
        this.contentNode.append(this.list.node, this.pop.row, this.reinstateIndex.row, this.branch);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Apply Stash');
        this.reload().catch(error => console.error('Forge: could not list the stashes', error));
    }

    protected async reload(): Promise<void> {
        const entries = await this.loadStashes(this.currentRepo);
        this.list.setItems(entries);
        const index = this.preselect ? entries.findIndex(entry => entry.oid === this.preselect) : -1;
        if (index >= 0) {
            this.list.select([index]);
        }
        this.update();
    }

    get value(): UnstashDialogValue | undefined {
        const entry = this.list.selection[0];
        if (!entry) {
            return undefined;
        }
        const branch = this.branch.value.trim();
        return { repo: this.currentRepo, entry, pop: this.pop.input.checked, reinstateIndex: this.reinstateIndex.input.checked, branch: branch || undefined };
    }

    protected override isValid(value: UnstashDialogValue | undefined, mode: DialogMode): DialogError {
        if (!value) {
            return mode === 'preview' ? '' : 'Select a stash';
        }
        if (value.branch !== undefined && (/[\s~^:?*[\\]/.test(value.branch) || value.branch.startsWith('-'))) {
            return 'Invalid branch name';
        }
        return '';
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.addUpdateListener(this.branch, 'input');
        this.addUpdateListener(this.pop.input, 'change');
    }

    protected override onUpdateRequest(msg: Message): void {
        super.onUpdateRequest(msg);
        if (this.acceptButton) {
            this.acceptButton.textContent = this.branch.value.trim() ? 'Create Branch' : this.pop.input.checked ? 'Pop Stash' : 'Apply Stash';
        }
        this.reinstateIndex.input.disabled = !!this.branch.value.trim();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.list.focus();
    }
}

// ---------------------------------------------------------------------------------------------- Shelve

export interface ShelveFile {
    readonly repo: string;
    readonly repoName: string;
    /** Repository-relative path. */
    readonly path: string;
    readonly kind: GitChangeKind;
    readonly checked: boolean;
}

export interface ShelveDialogValue {
    readonly name: string;
    readonly files: readonly ShelveFile[];
    readonly rollback: boolean;
}

/** «Shelve Changes»: name, the files (checkboxes), «Rollback changes after shelving». */
export class ShelveDialog extends AbstractDialog<ShelveDialogValue> {

    protected readonly name: HTMLInputElement;
    protected readonly files: CheckList<ShelveFile>;
    protected readonly rollback = checkbox('Rollback changes after shelving', 'rollback', true);

    constructor(files: readonly ShelveFile[], defaultName: string, multiRepo: boolean) {
        super({ title: 'Shelve Changes', maxWidth: 640 });
        this.addClass('forge-shelve-dialog');
        this.name = textInput('Name', 'name', defaultName);
        this.files = new CheckList(files, file => file.checked, {
            className: 'forge-shelve-files',
            ariaLabel: 'Files to shelve',
            label: file => fileCells(file.path, file.kind, multiRepo ? file.repoName : undefined)
        });
        this.toDispose.push(this.files);
        this.files.onChange.push(() => this.update());
        const all = checkbox('All files', 'all', files.every(file => file.checked));
        all.input.addEventListener('change', () => this.files.setAll(all.input.checked));
        this.contentNode.append(this.name, all.row, this.files.node, this.rollback.row);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Shelve Changes');
    }

    get value(): ShelveDialogValue {
        return { name: this.name.value.trim(), files: this.files.values, rollback: this.rollback.input.checked };
    }

    protected override isValid(value: ShelveDialogValue, mode: DialogMode): DialogError {
        if (value.files.length === 0) {
            return mode === 'preview' ? '' : 'Select the files to shelve';
        }
        return value.name ? '' : 'Enter a name';
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.addUpdateListener(this.name, 'input');
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.name.focus();
        this.name.select();
    }
}

// -------------------------------------------------------------------------------------------- Unshelve

export interface UnshelveDialogValue {
    readonly paths: readonly string[];
    /** All files of the shelf are selected (unshelve everything). */
    readonly all: boolean;
    readonly removeApplied: boolean;
}

/** «Unshelve Changes»: the files of a shelf (checkboxes), «Remove successfully applied files from the shelf». */
export class UnshelveDialog extends AbstractDialog<UnshelveDialogValue> {

    protected readonly files: CheckList<GitShelf['files'][number]>;
    protected readonly removeApplied = checkbox('Remove successfully applied files from the shelf', 'remove-applied', true);

    constructor(protected readonly shelf: GitShelf, selected: readonly string[]) {
        super({ title: `Unshelve Changes: ${shelf.name}`, maxWidth: 640 });
        this.addClass('forge-unshelve-dialog');
        const preselected = new Set(selected);
        this.files = new CheckList(shelf.files, file => preselected.size === 0 || preselected.has(file.path), {
            className: 'forge-unshelve-files',
            ariaLabel: 'Files to unshelve',
            label: file => fileCells(file.path, file.kind)
        });
        this.toDispose.push(this.files);
        this.files.onChange.push(() => this.update());
        this.contentNode.append(this.files.node, this.removeApplied.row);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Unshelve');
    }

    get value(): UnshelveDialogValue {
        const paths = this.files.values.map(file => file.path);
        return { paths, all: paths.length === this.shelf.files.length, removeApplied: this.removeApplied.input.checked };
    }

    protected override isValid(value: UnshelveDialogValue, mode: DialogMode): DialogError {
        return value.paths.length > 0 ? '' : mode === 'preview' ? '' : 'Select the files to unshelve';
    }
}
