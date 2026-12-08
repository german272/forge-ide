import { DisposableCollection } from '@theia/core/lib/common/disposable';
import type { MenuPath } from '@theia/core/lib/common/menu';
import { ForgeGitCommands } from '@forge/core';
import type { GitShelf, GitStashEntry } from '../../../common/git-advanced-protocol.js';
import type { GitChange } from '../../../common/git-protocol.js';
import type { GitToolWindowTabView } from '../../branches/branches-api.js';
import { button, codicon, element, listen } from '../../branches/ui/dom.js';
import type { GitOpenDiffArgs } from '../../git-frontend-api.js';
import { formatEntryDate, stashDiffRefs } from '../shelf-query.js';
import { SHELF_CONTEXT_MENU, STASH_CONTEXT_MENU, StashTabCommands } from '../stash-api.js';
import { fileCells } from './dialogs.js';
import { SelectableList } from './lists.js';
import type { StashServices } from './services.js';

interface ToolbarAction {
    readonly icon: string;
    readonly title: string;
    readonly command?: string;
    readonly run?: () => void;
    readonly className: string;
}

/**
 * Layout shared by the Stash and Shelf tabs: toolbar on top, the entries on the left, the files of the
 * selected entry on the right (both virtualized), an empty-state text.
 */
abstract class EntriesView<E> implements GitToolWindowTabView {

    readonly node: HTMLDivElement;
    protected readonly toolbar = element('div', 'forge-stash-toolbar');
    protected readonly empty = element('div', 'forge-stash-empty');
    protected readonly entries: SelectableList<E>;
    protected readonly files: SelectableList<GitChange>;
    protected readonly toDispose = new DisposableCollection();
    protected loadToken = 0;
    protected filesToken = 0;

    constructor(protected readonly services: StashServices, className: string, protected readonly menuPath: MenuPath, entryLabel: string) {
        this.node = element('div', `forge-stash-view ${className}`);
        this.node.tabIndex = -1;
        this.entries = new SelectableList<E>({
            className: `${className}-entries`,
            ariaLabel: entryLabel,
            key: entry => this.keyOf(entry),
            render: entry => this.renderEntry(entry),
            onSelectionChange: selected => this.entrySelected(selected[0]),
            onOpen: () => this.openEntry(),
            onContextMenu: (_, event) => this.services.contextMenu.render({
                menuPath: this.menuPath,
                anchor: { x: event.clientX, y: event.clientY },
                context: this.entries.node,
                includeAnchorArg: false
            })
        });
        this.files = new SelectableList<GitChange>({
            className: `${className}-files`,
            ariaLabel: 'Changed files',
            multi: true,
            key: change => change.path,
            render: change => fileCells(change.path, change.kind),
            onSelectionChange: selected => this.filesSelected(selected),
            onOpen: change => this.openFile(change)
        });
        this.toDispose.push(this.entries);
        this.toDispose.push(this.files);
        const panes = element('div', 'forge-stash-panes');
        const left = element('div', 'forge-stash-pane forge-stash-pane-entries');
        left.append(this.entries.node, this.empty);
        const right = element('div', 'forge-stash-pane forge-stash-pane-files');
        right.append(this.files.node);
        panes.append(left, right);
        this.node.append(this.toolbar, panes);
    }

    protected addActions(actions: readonly ToolbarAction[]): void {
        for (const action of actions) {
            const node = button(`forge-stash-tool ${action.className}`, '', action.title);
            node.setAttribute('aria-label', action.title);
            node.append(codicon(action.icon));
            listen(this.toDispose, node, 'click', () => {
                if (action.run) {
                    action.run();
                } else if (action.command) {
                    this.services.commands.executeCommand(action.command).catch(error => this.services.messages.error(String(error)));
                }
            });
            this.toolbar.append(node);
        }
    }

    protected abstract keyOf(entry: E): string;
    protected abstract renderEntry(entry: E): HTMLElement[];
    protected abstract fetchEntries(): Promise<readonly E[]>;
    protected abstract fetchFiles(entry: E): Promise<readonly GitChange[]>;
    protected abstract emptyText(): string;
    protected abstract select(entry: E | undefined, files: readonly GitChange[]): void;
    protected abstract openFile(change: GitChange): void;

    protected openEntry(): void {
        // Double click on an entry: nothing by default.
    }

    onShow(): void {
        this.reload();
    }

    onResize(): void {
        this.entries.refresh();
        this.files.refresh();
    }

    focus(): void {
        this.entries.focus();
    }

    dispose(): void {
        this.toDispose.dispose();
        this.node.remove();
    }

    /** Reloads now when the tab is visible, else on the next show (onShow reloads). */
    protected invalidate(): void {
        if (!this.node.hidden && this.node.isConnected) {
            this.reload();
        }
    }

    reload(): void {
        const token = ++this.loadToken;
        this.fetchEntries().then(entries => {
            if (token !== this.loadToken) {
                return;
            }
            this.entries.setItems(entries);
            this.empty.textContent = entries.length === 0 ? this.emptyText() : '';
            this.node.classList.toggle('forge-stash-view-empty', entries.length === 0);
        }).catch(error => {
            console.error('Forge: could not load the list', error);
            this.services.messages.error(`Could not load the list: ${error instanceof Error ? error.message : String(error)}`);
        });
    }

    protected entrySelected(entry: E | undefined): void {
        this.select(entry, []);
        const token = ++this.filesToken;
        if (entry === undefined) {
            this.files.setItems([], false);
            return;
        }
        this.fetchFiles(entry).then(files => {
            if (token === this.filesToken) {
                this.files.setItems(files, false);
            }
        }).catch(error => console.error('Forge: could not load the files', error));
    }

    protected filesSelected(files: readonly GitChange[]): void {
        this.select(this.entries.selection[0], files);
    }
}

/** «Stash» tab: `git stash list` of a repository, the files of the selected stash, diff on double click. */
export class StashView extends EntriesView<GitStashEntry> {

    protected readonly repoSelect = element('select', 'theia-select forge-stash-repo');
    protected repo: string | undefined;

    constructor(services: StashServices) {
        super(services, 'forge-git-stash', STASH_CONTEXT_MENU, 'Stashes');
        this.repoSelect.setAttribute('aria-label', 'Repository');
        this.toolbar.append(this.repoSelect);
        listen(this.toDispose, this.repoSelect, 'change', () => {
            this.repo = this.repoSelect.value;
            this.reload();
        });
        this.addActions([
            { icon: 'refresh', title: 'Refresh', className: 'forge-stash-refresh', run: () => this.reload() },
            { icon: 'add', title: 'Stash Changes…', className: 'forge-stash-create', command: ForgeGitCommands.STASH },
            { icon: 'check', title: 'Apply Stash', className: 'forge-stash-apply', command: StashTabCommands.APPLY },
            { icon: 'arrow-up', title: 'Pop Stash', className: 'forge-stash-pop', command: StashTabCommands.POP },
            { icon: 'git-branch', title: 'Unstash as Branch…', className: 'forge-stash-branch', command: StashTabCommands.UNSTASH_AS_BRANCH },
            { icon: 'trash', title: 'Drop Stash', className: 'forge-stash-drop', command: StashTabCommands.DROP },
            { icon: 'clear-all', title: 'Clear Stashes', className: 'forge-stash-clear', command: StashTabCommands.CLEAR }
        ]);
        const repositories = services.repositories;
        this.toDispose.push(repositories.onDidChangeRefs(repo => {
            if (repo === this.currentRepo) {
                this.invalidate();
            }
        }));
        this.toDispose.push(repositories.onDidChangeRepositories(() => {
            this.renderRepoSelect();
            this.invalidate();
        }));
        this.renderRepoSelect();
        repositories.ready.then(() => {
            this.renderRepoSelect();
            this.invalidate();
        }).catch(() => undefined);
    }

    get currentRepo(): string | undefined {
        const repositories = this.services.repositories.repositories;
        if (this.repo && repositories.some(repository => repository.root === this.repo)) {
            return this.repo;
        }
        return this.services.repositories.primary?.root;
    }

    protected renderRepoSelect(): void {
        const repositories = this.services.repositories.repositories;
        const current = this.currentRepo;
        this.repoSelect.replaceChildren(...repositories.map(repository => {
            const option = element('option', undefined, repository.name);
            option.value = repository.root;
            option.selected = repository.root === current;
            return option;
        }));
        this.repoSelect.hidden = repositories.length < 2;
    }

    protected keyOf(entry: GitStashEntry): string {
        return entry.oid;
    }

    protected renderEntry(entry: GitStashEntry): HTMLElement[] {
        const message = element('span', 'forge-stash-message', entry.message);
        message.title = `${entry.ref}: ${entry.message}`;
        return [
            message,
            element('span', 'forge-stash-muted', entry.branch ?? ''),
            element('span', 'forge-stash-date', formatEntryDate(entry.date))
        ];
    }

    protected async fetchEntries(): Promise<readonly GitStashEntry[]> {
        await this.services.repositories.ready;
        const repo = this.currentRepo;
        return repo ? this.services.server.getStashes(repo) : [];
    }

    protected async fetchFiles(entry: GitStashEntry): Promise<readonly GitChange[]> {
        const repo = this.currentRepo;
        return repo ? this.services.server.getStashChanges(repo, entry.oid) : [];
    }

    protected emptyText(): string {
        return this.currentRepo ? 'No stashes' : 'The project is not under Git';
    }

    protected select(entry: GitStashEntry | undefined): void {
        const repo = this.currentRepo;
        this.services.state.stash = entry && repo ? { repo, entry } : undefined;
    }

    protected openFile(change: GitChange): void {
        const entry = this.entries.selection[0];
        const repo = this.currentRepo;
        if (!entry || !repo) {
            return;
        }
        const refs = stashDiffRefs(entry.oid, change.kind);
        const args: GitOpenDiffArgs = { repo, path: change.path, origPath: change.origPath, left: refs.left, right: refs.right };
        this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, args).catch(error => this.services.messages.error(String(error)));
    }
}

/** «Shelf» tab: the shelved change lists of the project, their files, diff on double click. */
export class ShelfView extends EntriesView<GitShelf> {

    constructor(services: StashServices, protected readonly openShelvedDiff: (shelf: GitShelf, path: string) => void) {
        super(services, 'forge-git-shelf', SHELF_CONTEXT_MENU, 'Shelved changes');
        this.addActions([
            { icon: 'refresh', title: 'Refresh', className: 'forge-shelf-refresh', run: () => this.reload() },
            { icon: 'add', title: 'Shelve Changes…', className: 'forge-shelf-create', command: ForgeGitCommands.SHELVE },
            { icon: 'arrow-up', title: 'Unshelve…', className: 'forge-shelf-unshelve', command: StashTabCommands.UNSHELVE },
            { icon: 'edit', title: 'Rename…', className: 'forge-shelf-rename', command: StashTabCommands.RENAME_SHELF },
            { icon: 'trash', title: 'Delete', className: 'forge-shelf-delete', command: StashTabCommands.DELETE_SHELF }
        ]);
        this.toDispose.push(services.state.onDidChangeShelves(() => this.invalidate()));
        this.invalidate();
    }

    protected keyOf(shelf: GitShelf): string {
        return shelf.id;
    }

    protected renderEntry(shelf: GitShelf): HTMLElement[] {
        const name = element('span', 'forge-stash-message', shelf.name);
        name.title = shelf.name;
        const repo = this.services.repoLabel(shelf.repo);
        const count = `${shelf.files.length} ${shelf.files.length === 1 ? 'file' : 'files'}`;
        return [
            name,
            element('span', 'forge-stash-muted', repo ? `${repo} · ${count}` : count),
            element('span', 'forge-stash-date', formatEntryDate(shelf.date))
        ];
    }

    protected async fetchEntries(): Promise<readonly GitShelf[]> {
        await this.services.repositories.ready;
        const projectId = this.services.projectId;
        return projectId ? this.services.server.getShelves(projectId) : [];
    }

    protected async fetchFiles(shelf: GitShelf): Promise<readonly GitChange[]> {
        return shelf.files.map(file => ({ path: file.path, origPath: file.origPath, kind: file.kind, xy: '', staged: false, unstaged: true }));
    }

    protected emptyText(): string {
        return 'No shelved changes';
    }

    protected select(shelf: GitShelf | undefined, files: readonly GitChange[]): void {
        this.services.state.shelf = shelf ? { shelf, paths: files.map(file => file.path) } : undefined;
    }

    protected openFile(change: GitChange): void {
        const shelf = this.entries.selection[0];
        if (shelf) {
            this.openShelvedDiff(shelf, change.path);
        }
    }

    protected override openEntry(): void {
        this.services.commands.executeCommand(StashTabCommands.UNSHELVE).catch(error => this.services.messages.error(String(error)));
    }
}
