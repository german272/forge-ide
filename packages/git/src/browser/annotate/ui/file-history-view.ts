import '../../../../src/browser/annotate/style/file-history.css';
import { interfaces } from '@theia/core/shared/inversify';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { LOG_PAGE_SIZE } from '../../../common/git-advanced-protocol.js';
import type { GitFileHistoryEntry } from '../../../common/git-advanced-protocol.js';
import type { GitToolWindowTabView } from '../../branches/branches-api.js';
import { element, listen, themePx } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';
import { GitRepositories, GitToolWindowTabs } from '../../git-frontend-api.js';
import { FILE_HISTORY_CONTEXT_MENU, FileHistoryCommands, FileHistoryState, FileHistoryTarget } from '../annotate-api.js';
import { FileHistoryEntryArgs, baseName, formatDateTime, historyEntryArgs } from '../annotate-model.js';

/** Load the next page when the list is scrolled this many rows from its end. */
const LOAD_MORE_ROWS = 50;

export interface FileHistoryServices {
    readonly repositories: GitRepositories;
    readonly commands: CommandRegistry;
    readonly contextMenu: ContextMenuRenderer;
    readonly state: FileHistoryState;
}

/** Loaded with a dynamic import when the «History» tab is first shown. */
export function createFileHistoryView(container: interfaces.Container): FileHistoryView {
    return new FileHistoryView({
        repositories: container.get<GitRepositories>(GitRepositories),
        commands: container.get<CommandRegistry>(CommandRegistry),
        contextMenu: container.get<ContextMenuRenderer>(ContextMenuRenderer),
        state: container.get<FileHistoryState>(FileHistoryState)
    });
}

/**
 * «History» tab of the Git tool window: the commits of one file (`git log --follow`, pages of 500 loaded while
 * scrolling) as a virtualized list — subject (and the older path across renames), author, date, hash.
 * Double click / Enter: diff with the previous revision; context menu: Show Diff, Show in Git Log, Open
 * Repository Version.
 */
export class FileHistoryView implements GitToolWindowTabView {

    readonly node = element('div', 'forge-file-history');
    protected readonly title = element('span', 'forge-file-history-title');
    protected readonly pathLabel = element('span', 'forge-file-history-path');
    protected readonly statusLabel = element('span', 'forge-file-history-status');
    protected readonly list: VirtualRows;
    protected readonly toDispose = new DisposableCollection();

    protected target: FileHistoryTarget | undefined;
    protected entries: GitFileHistoryEntry[] = [];
    protected nextCursor: string | undefined;
    protected loading = false;
    protected error: string | undefined;
    protected generation = 0;
    protected selected = -1;
    /** Refs changed while the tab was hidden: reload on show. */
    protected stale = false;

    constructor(protected readonly services: FileHistoryServices) {
        this.list = new VirtualRows({
            className: 'forge-file-history-list',
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderRow(index),
            role: 'listbox',
            ariaLabel: 'File history'
        });
        this.toDispose.push(this.list);
        this.list.node.tabIndex = 0;
        const header = element('div', 'forge-file-history-header');
        header.append(this.title, this.pathLabel, this.statusLabel);
        this.node.append(header, this.list.node);

        listen(this.toDispose, this.list.node, 'scroll', () => this.maybeLoadMore());
        listen(this.toDispose, this.list.node, 'click', event => {
            const index = this.indexOf(event.target);
            if (index >= 0) {
                this.select(index);
            }
        });
        listen(this.toDispose, this.list.node, 'dblclick', event => {
            const index = this.indexOf(event.target);
            if (index >= 0) {
                this.select(index);
                this.run(FileHistoryCommands.SHOW_DIFF);
            }
        });
        listen(this.toDispose, this.list.node, 'contextmenu', event => {
            event.preventDefault();
            event.stopPropagation();
            const index = this.indexOf(event.target);
            if (index < 0) {
                return;
            }
            this.select(index);
            const args = this.selectedArgs();
            if (args) {
                this.services.contextMenu.render({ menuPath: FILE_HISTORY_CONTEXT_MENU, anchor: { x: event.clientX, y: event.clientY }, args: [args], context: this.list.node });
            }
        });
        listen(this.toDispose, this.list.node, 'keydown', event => this.handleKey(event));

        this.toDispose.push(services.state.onDidChangeTarget(target => {
            if (target) {
                this.load(target);
            }
        }));
        this.toDispose.push(services.repositories.onDidChangeRefs(repo => {
            if (this.target && repo === this.target.repo) {
                if (this.node.isConnected && !this.node.hidden) {
                    this.load(this.target);
                } else {
                    this.stale = true;
                }
            }
        }));
        const initial = services.state.target;
        if (initial) {
            this.load(initial);
        } else {
            this.renderHeader();
        }
    }

    onShow(): void {
        this.updateTabLabel();
        if (this.stale && this.target) {
            this.load(this.target);
        } else {
            this.list.refresh();
        }
    }

    onResize(): void {
        this.list.refresh();
        this.maybeLoadMore();
    }

    focus(): void {
        this.list.node.focus();
    }

    dispose(): void {
        this.generation++;
        this.toDispose.dispose();
        this.node.remove();
    }

    protected load(target: FileHistoryTarget): void {
        this.target = target;
        this.stale = false;
        this.generation++;
        this.entries = [];
        this.nextCursor = undefined;
        this.loading = false;
        this.error = undefined;
        this.selected = -1;
        this.services.state.setSelection(undefined);
        this.list.node.scrollTop = 0;
        this.list.setCount(0);
        this.renderHeader();
        this.updateTabLabel();
        this.fetchPage(undefined).catch(error => console.error('Forge: could not load the file history', error));
    }

    protected async fetchPage(cursor: string | undefined): Promise<void> {
        const target = this.target;
        if (!target || this.loading) {
            return;
        }
        const generation = this.generation;
        this.loading = true;
        this.renderHeader();
        try {
            const page = await this.services.repositories.server.getFileHistory({ repo: target.repo, path: target.path, cursor, limit: LOG_PAGE_SIZE });
            if (generation !== this.generation) {
                return;
            }
            this.entries.push(...page.entries);
            this.nextCursor = page.nextCursor;
            this.loading = false;
            this.list.setCount(this.entries.length);
            if (this.selected < 0 && this.entries.length > 0) {
                this.select(0);
            }
        } catch (error) {
            if (generation !== this.generation) {
                return;
            }
            this.loading = false;
            this.nextCursor = undefined;
            this.error = error instanceof Error ? error.message : String(error);
        }
        this.renderHeader();
        this.maybeLoadMore();
    }

    protected maybeLoadMore(): void {
        if (!this.nextCursor || this.loading) {
            return;
        }
        const node = this.list.node;
        if (node.scrollTop + node.clientHeight >= node.scrollHeight - LOAD_MORE_ROWS * this.list.rowHeight) {
            this.fetchPage(this.nextCursor).catch(error => console.error('Forge: could not load the file history', error));
        }
    }

    protected renderHeader(): void {
        const target = this.target;
        this.title.textContent = target ? `History: ${baseName(target.path)}` : 'History';
        this.pathLabel.textContent = target ? target.path : '';
        this.pathLabel.title = target ? `${target.repo}/${target.path}` : '';
        let status: string;
        if (!target) {
            status = 'Run «Show History for File» on a file';
        } else if (this.error) {
            status = `Could not load the history: ${this.error}`;
        } else if (this.loading && this.entries.length === 0) {
            status = 'Loading…';
        } else {
            const count = this.entries.length;
            status = `${count}${this.nextCursor ? '+' : ''} commit${count === 1 ? '' : 's'}`;
        }
        this.statusLabel.textContent = status;
        this.statusLabel.classList.toggle('forge-file-history-error', !!this.error);
        this.node.dataset.entries = String(this.entries.length);
        this.node.classList.toggle('forge-file-history-loading', this.loading);
    }

    /** The tab button shows «History: a.ts» like WebStorm. */
    protected updateTabLabel(): void {
        const button = this.node.closest('.forge-git-tool-window')?.querySelector<HTMLElement>(`.forge-git-tab[data-tab="${GitToolWindowTabs.FILE_HISTORY}"]`);
        if (button && this.target) {
            button.textContent = `History: ${baseName(this.target.path)}`;
            button.title = this.target.path;
        }
    }

    protected renderRow(index: number): HTMLElement {
        const entry = this.entries[index];
        const row = element('div', 'forge-file-history-row');
        if (!entry) {
            return row;
        }
        const commit = entry.commit;
        row.dataset.oid = commit.oid;
        row.setAttribute('role', 'option');
        const selected = index === this.selected;
        row.classList.toggle('forge-file-history-selected', selected);
        row.setAttribute('aria-selected', String(selected));
        const subject = element('span', 'forge-file-history-subject', commit.subject);
        subject.title = commit.subject;
        row.append(subject);
        if (this.target && entry.path !== this.target.path) {
            const path = element('span', 'forge-file-history-old-path', entry.path);
            path.title = entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path;
            row.append(path);
        } else if (entry.origPath) {
            const path = element('span', 'forge-file-history-old-path', `← ${entry.origPath}`);
            path.title = `Renamed from ${entry.origPath}`;
            row.append(path);
        }
        const author = element('span', 'forge-file-history-author', commit.author);
        author.title = commit.authorEmail ? `${commit.author} <${commit.authorEmail}>` : commit.author;
        row.append(
            author,
            element('span', 'forge-file-history-date', formatDateTime(commit.date)),
            element('span', 'forge-file-history-hash', commit.shortOid)
        );
        return row;
    }

    protected indexOf(target: EventTarget | null): number {
        const row = target instanceof Element ? target.closest<HTMLElement>('.forge-file-history-row') : null;
        const index = row ? Number(row.dataset.index) : -1;
        return Number.isInteger(index) && index >= 0 && index < this.entries.length ? index : -1;
    }

    protected select(index: number): void {
        if (index < 0 || index >= this.entries.length) {
            return;
        }
        this.selected = index;
        this.services.state.setSelection(this.selectedArgs());
        this.list.scrollToIndex(index);
        // Update the rendered rows in place: replacing them between the clicks of a double click loses it.
        for (const row of Array.from(this.list.node.querySelectorAll<HTMLElement>('.forge-file-history-row'))) {
            const isSelected = Number(row.dataset.index) === index;
            row.classList.toggle('forge-file-history-selected', isSelected);
            row.setAttribute('aria-selected', String(isSelected));
        }
        this.maybeLoadMore();
    }

    protected selectedArgs(): FileHistoryEntryArgs | undefined {
        const entry = this.entries[this.selected];
        return entry && this.target ? historyEntryArgs(this.target.repo, entry) : undefined;
    }

    protected run(command: string): void {
        const args = this.selectedArgs();
        if (args) {
            this.services.commands.executeCommand(command, args).catch(error => console.error(`Forge: ${command} failed`, error));
        }
    }

    protected handleKey(event: KeyboardEvent): void {
        const pageRows = Math.max(1, Math.floor(this.list.node.clientHeight / this.list.rowHeight) - 1);
        let next: number | undefined;
        switch (event.key) {
            case 'ArrowDown':
                next = this.selected + 1;
                break;
            case 'ArrowUp':
                next = this.selected - 1;
                break;
            case 'PageDown':
                next = this.selected + pageRows;
                break;
            case 'PageUp':
                next = this.selected - pageRows;
                break;
            case 'Home':
                next = 0;
                break;
            case 'End':
                next = this.entries.length - 1;
                break;
            case 'Enter':
                event.preventDefault();
                this.run(FileHistoryCommands.SHOW_DIFF);
                return;
            default:
                return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.select(Math.max(0, Math.min(this.entries.length - 1, next)));
    }
}
