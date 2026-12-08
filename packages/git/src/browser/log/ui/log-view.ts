import '../../../../src/browser/log/style/log.css';
import { interfaces } from '@theia/core/shared/inversify';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { ForgeGitCommands, ForgeMeasure } from '@forge/core';
import type { GitLogFilter, GitLogPage, GitLogRef } from '../../../common/git-advanced-protocol.js';
import type { GitStatus } from '../../../common/git-protocol.js';
import type { GitShowInLogArgs } from '../../git-frontend-api.js';
import { element, listen, themePx } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';
import { LOG_CONTEXT_MENU, LogView } from '../log-api.js';
import {
    DATE_RANGES, EMPTY_FILTER_STATE, LogDateRange, LogFilterState, LogListModel, SelectMode, formatLogDate, isFiltered, looksLikeHash, toLogFilter
} from '../log-model.js';
import { GraphMetrics, GraphTheme, graphMetrics, graphWidth, paintGraphRow, readGraphTheme } from './graph-painter.js';
import { LogDetails } from './log-details.js';
import { LogServices, logServices } from './log-services.js';

/** Start loading the next page when the last visible row is this close to the end. */
const LOAD_AHEAD_ROWS = 150;
/** Filters typed into text fields apply after this pause (Enter applies at once). */
const FILTER_DEBOUNCE_MS = 300;
/** Refs / HEAD change bursts (fetch, rebase) cause one reload. */
const RELOAD_DEBOUNCE_MS = 150;
/** Show Log with a commit loads at most this many pages looking for it. */
const MAX_REVEAL_PAGES = 40;
/** Ref labels shown on a row; the rest are counted ("+3"). */
const MAX_ROW_REFS = 3;

/**
 * The Log tab of the Git tool window: filter bar, virtualized commit list (graph on a small canvas per
 * visible row, subject with ref labels, author, date, hash), details on the right. Pages of 500 commits
 * come from the backend with the graph already laid out; the next page loads while scrolling near the end.
 * Reloads when refs or HEAD change, keeping the selection.
 */
export class LogViewImpl implements LogView {

    readonly node = element('div', 'forge-git-log');
    protected readonly toDispose = new DisposableCollection();
    protected readonly model = new LogListModel();
    protected readonly list: VirtualRows;
    protected readonly details: LogDetails;
    protected readonly status = element('div', 'forge-git-log-status');

    protected readonly repoSelect = element('select', 'theia-select forge-git-log-repo');
    protected readonly branchSelect = element('select', 'theia-select forge-git-log-branch-filter');
    protected readonly authorInput = element('input', 'theia-input forge-git-log-author-filter');
    protected readonly authorList = element('datalist');
    protected readonly dateSelect = element('select', 'theia-select forge-git-log-date-filter');
    protected readonly pathInput = element('input', 'theia-input forge-git-log-path-filter');
    protected readonly searchInput = element('input', 'theia-input forge-git-log-search');

    protected readonly rowHeight: number;
    protected readonly metrics: GraphMetrics;
    protected theme: GraphTheme;
    protected graphPx = 0;

    protected repo: string | undefined;
    protected filterState: LogFilterState = EMPTY_FILTER_STATE;
    /** The backend filter of the rows on screen (next pages use it). */
    protected filter: GitLogFilter = {};
    protected headKey: string | undefined;
    protected generation = 0;
    protected loading: Promise<void> | undefined;
    protected moreLoading: Promise<void> | undefined;
    protected dirty = true;
    /** The repositories are known (before that a reload would show «no repository»). */
    protected ready = false;
    /** The next first page scrolls to the top unless the focused commit is still listed (filters / repository changed). */
    protected scrollToTop = false;
    protected authorsRepo: string | undefined;
    protected filterTimer: ReturnType<typeof setTimeout> | undefined;
    protected reloadTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(protected readonly services: LogServices) {
        this.rowHeight = themePx('--forge-row-height', 22);
        this.metrics = graphMetrics(this.rowHeight);
        this.theme = readGraphTheme();
        this.node.tabIndex = -1;
        this.node.dataset.state = 'idle';

        this.list = new VirtualRows({
            className: 'forge-git-log-list',
            rowHeight: this.rowHeight,
            renderRow: index => this.renderRow(index),
            role: 'listbox',
            ariaLabel: 'Commits',
            overscan: 8
        });
        this.list.node.tabIndex = 0;
        this.list.node.setAttribute('aria-multiselectable', 'true');
        this.details = new LogDetails(services, this.rowHeight);
        this.toDispose.push(this.list);
        this.toDispose.push(this.details);

        const main = element('div', 'forge-git-log-main');
        const listPane = element('div', 'forge-git-log-list-pane');
        listPane.append(this.list.node, this.status);
        main.append(listPane, this.details.node);
        this.node.append(this.createFilterBar(), main);

        this.listenToList();
        this.listenToRepositories();
        this.toDispose.push({ dispose: () => this.services.selection.set(undefined) });
        this.init().catch(error => console.error('Forge: could not open the Git Log', error));
    }

    protected async init(): Promise<void> {
        await this.services.repositories.ready;
        this.ready = true;
        this.updateRepositories();
        if (this.dirty && this.isVisible()) {
            this.reload();
        }
    }

    // -----------------------------------------------------------------------------------------------------
    // Filter bar

    protected createFilterBar(): HTMLElement {
        const bar = element('div', 'forge-git-log-filters');
        this.repoSelect.title = 'Repository';
        this.repoSelect.setAttribute('aria-label', 'Repository');
        this.repoSelect.hidden = true;

        this.branchSelect.title = 'Branch';
        this.branchSelect.setAttribute('aria-label', 'Branch filter');
        this.fillBranches([], []);

        this.authorInput.type = 'text';
        this.authorInput.placeholder = 'User';
        this.authorInput.spellcheck = false;
        this.authorInput.setAttribute('aria-label', 'User filter');
        this.authorList.id = `forge-git-log-authors-${Math.random().toString(36).substring(2, 10)}`;
        this.authorInput.setAttribute('list', this.authorList.id);

        this.dateSelect.title = 'Date';
        this.dateSelect.setAttribute('aria-label', 'Date filter');
        for (const range of DATE_RANGES) {
            const option = element('option', undefined, range.label);
            option.value = range.value;
            this.dateSelect.append(option);
        }

        this.pathInput.type = 'text';
        this.pathInput.placeholder = 'Paths';
        this.pathInput.spellcheck = false;
        this.pathInput.title = 'Repository-relative paths, separated by commas';
        this.pathInput.setAttribute('aria-label', 'Paths filter');

        this.searchInput.type = 'search';
        this.searchInput.placeholder = 'Text or hash';
        this.searchInput.spellcheck = false;
        this.searchInput.setAttribute('aria-label', 'Search commit messages or hashes');

        bar.append(this.searchInput, this.repoSelect, this.branchSelect, this.authorInput, this.authorList, this.dateSelect, this.pathInput);

        listen(this.toDispose, this.repoSelect, 'change', () => this.switchRepository(this.repoSelect.value));
        listen(this.toDispose, this.branchSelect, 'change', () => this.applyFilters());
        listen(this.toDispose, this.dateSelect, 'change', () => this.applyFilters());
        for (const input of [this.authorInput, this.pathInput, this.searchInput]) {
            listen(this.toDispose, input, 'input', () => {
                clearTimeout(this.filterTimer);
                this.filterTimer = setTimeout(() => this.applyFilters(), FILTER_DEBOUNCE_MS);
            });
            listen(this.toDispose, input, 'keydown', event => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    this.applyFilters();
                } else if (event.key === 'Escape' && input.value) {
                    event.preventDefault();
                    event.stopPropagation();
                    input.value = '';
                    this.applyFilters();
                } else if (event.key === 'ArrowDown' && input === this.searchInput) {
                    event.preventDefault();
                    this.focus();
                }
            });
        }
        listen(this.toDispose, this.authorInput, 'focus', () => this.loadAuthors());
        return bar;
    }

    protected readFilterState(): LogFilterState {
        const date = DATE_RANGES.find(range => range.value === this.dateSelect.value)?.value ?? 'any';
        return {
            branch: this.branchSelect.value || undefined,
            author: this.authorInput.value,
            date: date as LogDateRange,
            paths: this.pathInput.value,
            search: this.searchInput.value
        };
    }

    protected applyFilters(): void {
        clearTimeout(this.filterTimer);
        const next = this.readFilterState();
        if (JSON.stringify(next) === JSON.stringify(this.filterState)) {
            return;
        }
        this.filterState = next;
        this.scrollToTop = true;
        this.node.classList.toggle('forge-git-log-filtered', isFiltered(next));
        this.reload();
    }

    protected clearFilters(): void {
        this.branchSelect.value = '';
        this.authorInput.value = '';
        this.dateSelect.value = 'any';
        this.pathInput.value = '';
        this.searchInput.value = '';
        this.filterState = EMPTY_FILTER_STATE;
        this.node.classList.remove('forge-git-log-filtered');
    }

    protected fillBranches(local: readonly string[], remote: readonly string[]): void {
        const current = this.branchSelect.value;
        const all = element('option', undefined, 'All branches');
        all.value = '';
        const options: HTMLElement[] = [all];
        const group = (label: string, names: readonly string[]): void => {
            if (names.length === 0) {
                return;
            }
            const node = element('optgroup');
            node.label = label;
            for (const name of names) {
                const option = element('option', undefined, name);
                option.value = name;
                node.append(option);
            }
            options.push(node);
        };
        group('Local', local);
        group('Remote', remote);
        if (current && !local.includes(current) && !remote.includes(current)) {
            const option = element('option', undefined, current);
            option.value = current;
            options.push(option);
        }
        this.branchSelect.replaceChildren(...options);
        this.branchSelect.value = current;
    }

    protected async loadBranches(): Promise<void> {
        const repo = this.repo;
        if (!repo) {
            return;
        }
        const branches = await this.services.server.getBranches(repo);
        if (repo === this.repo) {
            this.fillBranches(branches.local.map(ref => ref.name), branches.remote.filter(ref => !ref.name.endsWith('/HEAD')).map(ref => ref.name));
        }
    }

    protected loadAuthors(): void {
        const repo = this.repo;
        if (!repo || this.authorsRepo === repo) {
            return;
        }
        this.authorsRepo = repo;
        this.services.server.getAuthors(repo).then(authors => {
            if (repo !== this.repo) {
                return;
            }
            const seen = new Set<string>();
            const options: HTMLOptionElement[] = [];
            for (const author of authors) {
                if (!seen.has(author.name)) {
                    seen.add(author.name);
                    const option = element('option');
                    option.value = author.name;
                    option.label = author.email;
                    options.push(option);
                }
            }
            this.authorList.replaceChildren(...options);
        }, error => {
            this.authorsRepo = undefined;
            console.warn('Forge git: authors', error);
        });
    }

    // -----------------------------------------------------------------------------------------------------
    // Repositories and reloads

    protected listenToRepositories(): void {
        const { repositories } = this.services;
        this.toDispose.push(repositories.onDidChangeRepositories(() => this.updateRepositories()));
        this.toDispose.push(repositories.onDidChangeRefs(repo => {
            if (repo === this.repo) {
                this.details.invalidate();
                this.scheduleReload();
                this.loadBranches().catch(() => undefined);
            }
        }));
        this.toDispose.push(repositories.onDidChangeStatus(status => this.onStatus(status)));
    }

    protected onStatus(status: GitStatus): void {
        if (status.repo !== this.repo) {
            return;
        }
        const key = `${status.branch.head ?? ''}\0${status.branch.oid ?? ''}\0${status.branch.detached}`;
        const changed = this.headKey !== undefined && this.headKey !== key;
        this.headKey = key;
        if (changed) {
            this.scheduleReload();
        }
    }

    protected updateRepositories(): void {
        const repositories = this.services.repositories.repositories;
        this.repoSelect.hidden = repositories.length < 2;
        this.repoSelect.replaceChildren(...repositories.map(repo => {
            const option = element('option', undefined, repo.name);
            option.value = repo.root;
            return option;
        }));
        if (this.ready && (this.repo === undefined || !repositories.some(repo => repo.root === this.repo))) {
            const next = this.services.repositories.primary?.root;
            if (next !== this.repo) {
                this.setRepository(next);
                if (this.isVisible()) {
                    this.reload();
                }
            }
        }
        if (this.repo) {
            this.repoSelect.value = this.repo;
        }
    }

    protected setRepository(repo: string | undefined): void {
        this.repo = repo;
        this.node.dataset.repo = repo ?? '';
        this.model.clearSelection();
        this.publishSelection();
        this.branchSelect.value = '';
        this.filterState = this.readFilterState();
        this.authorsRepo = undefined;
        this.authorList.replaceChildren();
        const status = repo ? this.services.repositories.getStatus(repo) : undefined;
        this.headKey = status ? `${status.branch.head ?? ''}\0${status.branch.oid ?? ''}\0${status.branch.detached}` : undefined;
        this.fillBranches([], []);
        this.scrollToTop = true;
        this.dirty = true;
    }

    protected switchRepository(repo: string): void {
        if (repo === this.repo || !this.services.repository(repo)) {
            return;
        }
        this.setRepository(repo);
        this.reload();
    }

    protected scheduleReload(): void {
        clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => {
            if (this.isVisible()) {
                this.reload();
            } else {
                this.dirty = true;
            }
        }, RELOAD_DEBOUNCE_MS);
    }

    protected isVisible(): boolean {
        return this.node.isConnected && this.node.getClientRects().length > 0;
    }

    /** Loads the first page (filters of the bar); the selection is kept where the commits still are. */
    reload(): Promise<void> {
        const loading = this.loadFirstPage();
        this.loading = loading;
        return loading;
    }

    protected async loadFirstPage(): Promise<void> {
        clearTimeout(this.reloadTimer);
        this.dirty = false;
        const repo = this.repo;
        const generation = ++this.generation;
        if (!repo) {
            this.model.reset({ commits: [], graph: [], maxColumns: 0 });
            this.applyRows();
            this.setState('empty', 'No Git repository in this project');
            return;
        }
        this.setState('loading', this.model.count === 0 ? 'Loading commits…' : undefined);
        const state = this.filterState;
        const now = Date.now();
        const start = performance.now();
        let filter = toLogFilter(state, now, looksLikeHash(state.search));
        let page: GitLogPage;
        try {
            page = await this.services.server.getLog({ repo, filter });
            if (page.commits.length === 0 && filter.hash !== undefined) {
                // Not a commit: search the messages instead.
                filter = toLogFilter(state, now);
                page = await this.services.server.getLog({ repo, filter });
            }
        } catch (error) {
            if (generation === this.generation) {
                this.model.reset({ commits: [], graph: [], maxColumns: 0 });
                this.applyRows();
                this.setState('error', `Cannot load the log: ${error instanceof Error ? error.message : String(error)}`);
            }
            return;
        }
        if (generation !== this.generation) {
            return;
        }
        this.filter = filter;
        const focusBefore = this.model.focus;
        this.model.reset(page);
        this.applyRows();
        if (page.commits.length === 0) {
            this.setState('empty', isFiltered(state) ? 'No commits match the filters' : 'No commits yet');
        } else {
            this.setState('ready');
        }
        const focusIndex = this.model.focusIndex;
        const scrollToTop = this.scrollToTop;
        this.scrollToTop = false;
        if (focusIndex >= 0 && focusBefore === this.model.focus) {
            this.list.scrollToIndex(focusIndex);
        } else if (scrollToTop || focusBefore !== undefined) {
            this.list.node.scrollTop = 0;
        }
        this.selectionChanged();
        this.recordFirstPage(start, repo, page.commits.length);
        if (generation === this.generation) {
            this.loadBranches().catch(error => console.warn('Forge git: branches of the Log filter', error));
        }
        this.maybeLoadMore();
    }

    /** ForgeMeasure.GitLogFirstPage: request of the first page → its rows painted (a task queued from rAF runs after paint). */
    protected recordFirstPage(start: number, repo: string, commits: number): void {
        if (!this.isVisible()) {
            return;
        }
        requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                const end = performance.now();
                try {
                    performance.measure(ForgeMeasure.GitLogFirstPage, { start: Math.min(start, end), end, detail: { repo, commits } });
                } catch (error) {
                    console.warn('Forge git: could not record the Log measure', error);
                }
            };
            channel.port2.postMessage(undefined);
        });
    }

    protected setState(state: 'loading' | 'ready' | 'empty' | 'error', text?: string): void {
        this.node.dataset.state = state;
        this.node.dataset.count = String(this.model.count);
        this.status.textContent = text ?? '';
        this.status.hidden = !text;
    }

    /** Next page when the end of the loaded rows is near. */
    protected maybeLoadMore(): void {
        if (!this.model.hasMore || this.moreLoading) {
            return;
        }
        const lastVisible = Math.ceil((this.list.node.scrollTop + this.list.node.clientHeight) / this.rowHeight);
        if (lastVisible >= this.model.count - LOAD_AHEAD_ROWS || this.model.focusIndex >= this.model.count - LOAD_AHEAD_ROWS) {
            this.loadMore().catch(error => console.warn('Forge git: next Log page', error));
        }
    }

    protected loadMore(): Promise<void> {
        if (this.moreLoading) {
            return this.moreLoading;
        }
        const repo = this.repo;
        const cursor = this.model.nextCursor;
        if (!repo || !cursor) {
            return Promise.resolve();
        }
        const generation = this.generation;
        const filter = this.filter;
        const loading = (async () => {
            try {
                const page = await this.services.server.getLog({ repo, filter, cursor });
                if (generation !== this.generation) {
                    return;
                }
                this.model.append(page);
                this.applyRows();
                this.node.dataset.count = String(this.model.count);
            } finally {
                this.moreLoading = undefined;
                if (generation !== this.generation) {
                    // A reload replaced the rows meanwhile: its own next page was blocked by this one.
                    this.maybeLoadMore();
                }
            }
        })();
        this.moreLoading = loading;
        return loading;
    }

    protected applyRows(): void {
        this.graphPx = graphWidth(this.metrics, Math.max(1, this.model.maxColumns));
        this.list.setCount(this.model.count);
    }

    // -----------------------------------------------------------------------------------------------------
    // Rows

    protected renderRow(index: number): HTMLElement {
        const commit = this.model.commits[index];
        const graph = this.model.graph[index];
        // `forge-log-row`: alias the other stage 6 e2e scenarios use.
        const row = element('div', 'forge-git-log-row forge-log-row');
        if (!commit || !graph) {
            return row;
        }
        const selected = this.model.isSelected(index);
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(selected));
        row.dataset.oid = commit.oid;
        row.classList.toggle('forge-git-log-row-selected', selected);
        row.classList.toggle('forge-git-log-row-focused', commit.oid === this.model.focus);
        row.classList.toggle('forge-git-log-row-head', !!commit.isHead);
        row.classList.toggle('forge-git-log-row-merge', commit.parents.length > 1);

        const canvas = element('canvas', 'forge-git-log-graph');
        canvas.setAttribute('aria-hidden', 'true');
        paintGraphRow(canvas, graph, this.graphPx, this.metrics, this.theme, !!commit.isHead);

        const subjectCell = element('div', 'forge-git-log-subject-cell');
        subjectCell.append(element('span', 'forge-git-log-subject', commit.subject));
        if (commit.refs.length > 0) {
            subjectCell.append(this.renderRefs(commit.refs));
        }
        const author = element('span', 'forge-git-log-author', commit.author);
        author.title = `${commit.author} <${commit.authorEmail}>`;
        const date = element('span', 'forge-git-log-date', formatLogDate(commit.date, Date.now()));
        const hash = element('span', 'forge-git-log-hash', commit.shortOid);
        row.append(canvas, subjectCell, author, date, hash);
        row.title = commit.subject;
        return row;
    }

    protected renderRefs(refs: readonly GitLogRef[]): HTMLElement {
        const node = element('span', 'forge-git-log-refs');
        for (const ref of refs.slice(0, MAX_ROW_REFS)) {
            const label = element('span', `forge-git-log-ref forge-git-log-ref-${ref.type}${ref.head ? ' forge-git-log-ref-head' : ''}`, ref.name);
            label.dataset.ref = ref.name;
            label.title = `${ref.type === 'tag' ? 'Tag' : ref.type === 'remote' ? 'Remote branch' : ref.head ? 'Current branch' : 'Local branch'} ${ref.name}`;
            node.append(label);
        }
        if (refs.length > MAX_ROW_REFS) {
            const more = element('span', 'forge-git-log-ref forge-git-log-ref-more', `+${refs.length - MAX_ROW_REFS}`);
            more.title = refs.slice(MAX_ROW_REFS).map(ref => ref.name).join('\n');
            node.append(more);
        }
        return node;
    }

    protected rowIndexOf(target: EventTarget | null): number {
        const row = target instanceof Element ? target.closest<HTMLElement>('.forge-git-log-row') : null;
        return row?.dataset.index !== undefined ? Number(row.dataset.index) : -1;
    }

    // -----------------------------------------------------------------------------------------------------
    // Selection, keyboard, context menu

    protected listenToList(): void {
        const node = this.list.node;
        listen(this.toDispose, node, 'scroll', () => this.maybeLoadMore());
        listen(this.toDispose, node, 'mousedown', event => {
            const index = this.rowIndexOf(event.target);
            if (index < 0) {
                return;
            }
            if (event.button === 2) {
                if (!this.model.isSelected(index)) {
                    this.select(index, 'replace');
                }
                return;
            }
            if (event.button !== 0) {
                return;
            }
            const mode: SelectMode = event.shiftKey ? 'range' : (event.metaKey || event.ctrlKey) ? 'toggle' : 'replace';
            this.select(index, mode);
        });
        listen(this.toDispose, node, 'contextmenu', event => {
            event.preventDefault();
            event.stopPropagation();
            const index = this.rowIndexOf(event.target);
            if (index >= 0) {
                this.openContextMenu(event.clientX, event.clientY);
            }
        });
        listen(this.toDispose, node, 'keydown', event => this.onKeyDown(event));
    }

    protected onKeyDown(event: KeyboardEvent): void {
        const page = Math.max(1, Math.floor(this.list.node.clientHeight / this.rowHeight) - 1);
        const mod = event.metaKey || event.ctrlKey;
        const move = (delta: number): void => {
            event.preventDefault();
            const index = this.model.move(delta, event.shiftKey);
            if (index >= 0) {
                this.selectionChanged(index);
            }
        };
        switch (event.key) {
            case 'ArrowDown': return move(1);
            case 'ArrowUp': return move(-1);
            case 'PageDown': return move(page);
            case 'PageUp': return move(-page);
            case 'Home': return move(-this.model.count);
            case 'End': return move(this.model.count);
        }
        if (mod && event.key.toLowerCase() === 'a') {
            event.preventDefault();
            this.model.selectAll();
            this.selectionChanged();
        } else if (mod && event.key.toLowerCase() === 'c') {
            event.preventDefault();
            this.services.commands.executeCommand(ForgeGitCommands.COPY_REVISION).catch(() => undefined);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            this.details.node.querySelector<HTMLElement>('.forge-git-log-files')?.focus();
        } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const row = this.list.rowElement(this.model.focusIndex);
            const rect = (row ?? this.list.node).getBoundingClientRect();
            this.openContextMenu(rect.left + rect.width / 3, rect.top + rect.height);
        }
    }

    protected select(index: number, mode: SelectMode): void {
        this.model.select(index, mode);
        this.selectionChanged(index);
    }

    protected selectionChanged(reveal?: number): void {
        this.list.refresh();
        if (reveal !== undefined && reveal >= 0) {
            this.list.scrollToIndex(reveal);
        }
        this.publishSelection();
        if (this.repo) {
            this.details.show(this.repo, this.model.detailsCommit, this.model.selectionSize);
        }
        this.maybeLoadMore();
    }

    protected publishSelection(): void {
        const oids = this.model.selectedOids();
        this.services.selection.set(this.repo && oids.length > 0 ? { repo: this.repo, oids } : undefined);
    }

    protected openContextMenu(x: number, y: number): void {
        if (this.model.selectionSize === 0) {
            return;
        }
        this.services.contextMenu.render({
            menuPath: LOG_CONTEXT_MENU,
            anchor: { x, y },
            context: this.list.node,
            onHide: () => this.list.node.focus()
        });
    }

    // -----------------------------------------------------------------------------------------------------
    // LogView

    async reveal(args: GitShowInLogArgs): Promise<boolean> {
        if (!this.ready) {
            await this.services.repositories.ready;
            this.ready = true;
            this.updateRepositories();
        }
        if (args.repo !== this.repo && this.services.repository(args.repo)) {
            this.setRepository(args.repo);
            this.repoSelect.value = args.repo;
            await this.reload();
        } else if (this.dirty || !this.loading) {
            await this.reload();
        } else {
            await this.loading;
        }
        let index = this.model.find(args.oid);
        if (index < 0 && isFiltered(this.filterState)) {
            this.clearFilters();
            await this.reload();
            index = this.model.find(args.oid);
        }
        for (let pages = 0; index < 0 && this.model.hasMore && pages < MAX_REVEAL_PAGES; pages++) {
            await this.loadMore();
            index = this.model.find(args.oid);
        }
        if (index < 0) {
            return false;
        }
        this.model.select(index, 'replace');
        this.selectionChanged();
        const top = index * this.rowHeight - Math.max(0, (this.list.node.clientHeight - this.rowHeight) / 2);
        this.list.node.scrollTop = Math.max(0, top);
        this.list.refresh();
        this.focus();
        return true;
    }

    onShow(): void {
        if (!this.ready || !this.isVisible()) {
            return;
        }
        this.theme = readGraphTheme();
        if (this.dirty) {
            this.reload();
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
        clearTimeout(this.filterTimer);
        clearTimeout(this.reloadTimer);
        ++this.generation;
        this.toDispose.dispose();
        this.node.remove();
    }
}

export function createLogView(container: interfaces.Container): LogView {
    return new LogViewImpl(logServices(container));
}
