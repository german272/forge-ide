import * as React from '@theia/core/shared/react';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Message } from '@theia/core/shared/@lumino/messaging';
import URI from '@theia/core/lib/common/uri';
import { FindQuery, queryTitle } from '../../common/find-query.js';
import { buildTreeRows, countMatches, fileId, folderId, lineId, removeRow, stepOccurrence, TreeRow } from '../../common/result-tree.js';
import { FileMatches, LineMatch } from '../../common/search-protocol.js';
import { rowText } from '../../common/search-results.js';
import { buildSearchRegExp } from '../../common/text-search.js';
import { dirName, relativePath } from '../../common/uri-paths.js';
import { FIND_TOOL_WINDOW_ID } from '../search-commands.js';
import { FindServices } from './find-services.js';
import { PreviewEditor } from './preview-editor.js';
import { ReplaceService } from './replace-service.js';
import { RunHandle, SearchRunner } from './search-runner.js';
import { HighlightedText, themeRowHeight, VirtualList } from './virtual-list.js';

/** The Find window lists everything up to this many matches. */
export const FIND_WINDOW_LIMIT = 50_000;
export const FIND_WINDOW_WIDGET_ID = 'forge-find-window';

export interface FindTabInput {
    readonly query: FindQuery;
    /** Set for searches started from Replace in Files: the tab offers Replace Selected / Replace All. */
    readonly replace?: string;
    /** Complete results to show right away; otherwise the tab runs the search itself. */
    readonly files?: FileMatches[];
}

interface FindTab {
    readonly id: number;
    query: FindQuery;
    replace: string | undefined;
    files: FileMatches[];
    regex: RegExp | undefined;
    searching: boolean;
    truncated: boolean;
    error: string | undefined;
    pinned: boolean;
    groupByFolder: boolean;
    collapsed: Set<string>;
    selectedId: string | undefined;
    handle: RunHandle | undefined;
    rows: TreeRow[] | undefined;
}

/**
 * Owns the Find tool window: creates its widget on the first Open in Find Window and only then
 * registers the tool window, so the stripe button appears after the first use (spec). The widget
 * is not created through the WidgetManager, so the layout restorer does not bring back stale
 * results after a restart.
 */
export class FindWindow {

    protected widget: FindWindowWidget | undefined;

    constructor(
        protected readonly services: FindServices,
        protected readonly runner: SearchRunner,
        protected readonly replaceService: ReplaceService
    ) { }

    async show(input: FindTabInput): Promise<void> {
        const widget = this.ensureWidget();
        widget.addTab(input);
        this.ensureRegistered();
        await this.services.toolWindows.show(FIND_TOOL_WINDOW_ID, true);
        widget.focusList();
    }

    hasOccurrences(): boolean {
        return !!this.widget && !this.widget.isDisposed && this.widget.hasOccurrences();
    }

    async stepOccurrence(delta: 1 | -1): Promise<void> {
        if (this.widget && !this.widget.isDisposed) {
            await this.widget.step(delta);
        }
    }

    protected ensureWidget(): FindWindowWidget {
        if (!this.widget || this.widget.isDisposed) {
            this.widget = new FindWindowWidget(this.services, this.runner, this.replaceService);
        }
        return this.widget;
    }

    protected ensureRegistered(): void {
        const registry = this.services.toolWindowRegistry;
        if (!registry.get(FIND_TOOL_WINDOW_ID)) {
            registry.register({
                id: FIND_TOOL_WINDOW_ID,
                label: 'Find',
                iconClass: 'forge-icon forge-icon-find',
                defaultZone: 'leftBottom',
                order: 50,
                ownsWidget: widgetId => widgetId === FIND_WINDOW_WIDGET_ID,
                open: async () => this.ensureWidget()
            });
        }
    }
}

export class FindWindowWidget extends ReactWidget {

    protected readonly tabs: FindTab[] = [];
    protected activeId: number | undefined;
    protected nextTabId = 1;
    protected preview: PreviewEditor | undefined;
    protected list: HTMLElement | null = null;
    protected updateTimer: number | undefined;
    protected readonly rowHeight = themeRowHeight();

    constructor(
        protected readonly services: FindServices,
        protected readonly runner: SearchRunner,
        protected readonly replaceService: ReplaceService
    ) {
        super();
        this.id = FIND_WINDOW_WIDGET_ID;
        this.title.label = 'Find';
        this.title.caption = 'Find';
        this.title.iconClass = 'forge-icon forge-icon-find';
        this.title.closable = false;
        this.addClass('forge-find-window');
        this.node.tabIndex = -1;
    }

    // ------------------------------------------------------------------ tabs

    /** WebStorm: a new search replaces the active tab unless it is pinned. */
    addTab(input: FindTabInput): void {
        const reusable = this.activeTab();
        const built = buildSearchRegExp(input.query.text, input.query);
        const tab: FindTab = {
            id: reusable && !reusable.pinned ? reusable.id : this.nextTabId++,
            query: input.query,
            replace: input.replace,
            files: input.files ? [...input.files] : [],
            regex: built instanceof RegExp ? built : undefined,
            searching: false,
            truncated: false,
            error: undefined,
            pinned: false,
            groupByFolder: reusable?.groupByFolder ?? true,
            collapsed: new Set(),
            selectedId: undefined,
            handle: undefined,
            rows: undefined
        };
        if (reusable && !reusable.pinned) {
            reusable.handle?.cancel();
            this.tabs.splice(this.tabs.indexOf(reusable), 1, tab);
        } else {
            this.tabs.push(tab);
        }
        this.activeId = tab.id;
        if (input.files) {
            this.selectFirstLine(tab);
        } else {
            this.rerun(tab);
        }
        this.update();
    }

    protected activeTab(): FindTab | undefined {
        return this.tabs.find(tab => tab.id === this.activeId);
    }

    protected activateTab(tab: FindTab): void {
        this.activeId = tab.id;
        this.update();
        this.showPreview(tab);
    }

    protected closeTab(tab: FindTab): void {
        tab.handle?.cancel();
        const index = this.tabs.indexOf(tab);
        this.tabs.splice(index, 1);
        if (this.activeId === tab.id) {
            const next = this.tabs[Math.min(index, this.tabs.length - 1)];
            this.activeId = next?.id;
            if (next) {
                this.showPreview(next);
            } else {
                this.preview?.clear();
            }
        }
        this.update();
    }

    protected rerun(tab: FindTab): void {
        tab.handle?.cancel();
        tab.files = [];
        tab.rows = undefined;
        tab.searching = true;
        tab.truncated = false;
        tab.error = undefined;
        const keepSelection = tab.selectedId;
        void this.runner.run(tab.query, `find-window-${tab.id}`, FIND_WINDOW_LIMIT, {
            onResults: files => {
                tab.files.push(...files);
                tab.rows = undefined;
                if (!tab.selectedId) {
                    this.selectFirstLine(tab);
                }
                this.scheduleUpdate();
            },
            onDone: done => {
                tab.searching = false;
                tab.truncated = done.truncated;
                tab.error = done.error;
                tab.rows = undefined;
                if (keepSelection && this.rowsOf(tab).some(row => row.id === keepSelection)) {
                    tab.selectedId = keepSelection;
                }
                this.update();
                if (tab.id === this.activeId) {
                    this.showPreview(tab);
                }
            }
        }).then(handle => {
            tab.handle = handle;
        });
    }

    protected scheduleUpdate(): void {
        if (this.updateTimer === undefined) {
            this.updateTimer = window.setTimeout(() => {
                this.updateTimer = undefined;
                this.update();
            }, 50);
        }
    }

    // ------------------------------------------------------------------ rows and selection

    protected rowsOf(tab: FindTab): TreeRow[] {
        if (!tab.rows) {
            tab.rows = buildTreeRows(tab.files, { groupByFolder: tab.groupByFolder, collapsed: tab.collapsed });
        }
        return tab.rows;
    }

    protected selectFirstLine(tab: FindTab): void {
        const first = tab.files[0];
        if (first && first.matches.length > 0) {
            tab.selectedId = lineId(first.fileUri, 0);
            if (tab.id === this.activeId) {
                this.showPreview(tab);
            }
        }
    }

    protected selectRow(tab: FindTab, row: TreeRow | undefined): void {
        if (!row) {
            return;
        }
        tab.selectedId = row.id;
        this.update();
        this.showPreview(tab);
    }

    protected selectedRow(tab: FindTab): TreeRow | undefined {
        return this.rowsOf(tab).find(row => row.id === tab.selectedId);
    }

    protected toggle(tab: FindTab, row: TreeRow, expand?: boolean): void {
        if (!row.expandable) {
            return;
        }
        const shouldExpand = expand ?? !row.expanded;
        if (shouldExpand) {
            tab.collapsed.delete(row.id);
        } else {
            tab.collapsed.add(row.id);
        }
        tab.rows = undefined;
        this.update();
    }

    protected setAllCollapsed(tab: FindTab, collapsed: boolean): void {
        tab.collapsed = new Set();
        if (collapsed) {
            for (const file of tab.files) {
                tab.collapsed.add(fileId(file.fileUri));
                tab.collapsed.add(folderId(file.rootUri, dirName(relativePath(file.rootUri, file.fileUri))));
            }
            const selected = tab.selectedId;
            if (selected?.startsWith('m:')) {
                tab.selectedId = undefined;
            }
        }
        tab.rows = undefined;
        this.update();
    }

    protected removeSelected(tab: FindTab): void {
        const rows = this.rowsOf(tab);
        const index = rows.findIndex(row => row.id === tab.selectedId);
        if (index < 0) {
            return;
        }
        tab.files = removeRow(tab.files, rows[index].id);
        tab.rows = undefined;
        const next = this.rowsOf(tab);
        tab.selectedId = next[Math.min(index, next.length - 1)]?.id;
        this.update();
        this.showPreview(tab);
    }

    protected occurrenceOf(tab: FindTab, row: TreeRow | undefined): { fileUri: string; match: LineMatch; matchIndex: number } | undefined {
        if (!row?.fileUri) {
            return undefined;
        }
        const file = tab.files.find(entry => entry.fileUri === row.fileUri);
        const matchIndex = row.matchIndex ?? 0;
        const match = file?.matches[matchIndex];
        return match ? { fileUri: row.fileUri, match, matchIndex } : undefined;
    }

    protected showPreview(tab: FindTab): void {
        const occurrence = this.occurrenceOf(tab, this.selectedRow(tab));
        if (occurrence && this.preview) {
            void this.preview.show(occurrence.fileUri, occurrence.match, tab.regex);
        }
    }

    protected async openOccurrence(fileUri: string, match: LineMatch): Promise<void> {
        const line = match.line - 1;
        await this.services.editorManager.open(new URI(fileUri), {
            mode: 'activate',
            selection: { start: { line, character: match.column }, end: { line, character: match.column + match.length } }
        });
    }

    hasOccurrences(): boolean {
        const tab = this.activeTab();
        return !!tab && tab.files.length > 0;
    }

    /** Next / previous occurrence in tree order, expanding its file, opened in an editor. */
    async step(delta: 1 | -1): Promise<void> {
        const tab = this.activeTab();
        if (!tab) {
            return;
        }
        const current = this.occurrenceOf(tab, this.selectedRow(tab));
        const currentLine = current && tab.selectedId?.startsWith('m:') ? current : undefined;
        const next = stepOccurrence(tab.files, tab.groupByFolder, currentLine, delta);
        if (!next) {
            return;
        }
        tab.collapsed.delete(fileId(next.fileUri));
        const file = tab.files.find(entry => entry.fileUri === next.fileUri);
        if (file) {
            tab.collapsed.delete(folderId(file.rootUri, dirName(relativePath(file.rootUri, file.fileUri))));
        }
        tab.rows = undefined;
        tab.selectedId = lineId(next.fileUri, next.matchIndex);
        this.update();
        this.showPreview(tab);
        await this.openOccurrence(next.fileUri, next.match);
    }

    // ------------------------------------------------------------------ replace

    protected async replaceRows(tab: FindTab, all: boolean): Promise<void> {
        const regex = tab.regex;
        if (!regex || tab.replace === undefined) {
            return;
        }
        const row = this.selectedRow(tab);
        if (!all && row?.kind === 'line') {
            const occurrence = this.occurrenceOf(tab, row);
            if (occurrence) {
                await this.replaceService.replaceOne(occurrence.fileUri, occurrence.match, regex, tab.replace, tab.query.regex);
            }
        } else {
            const files = all || !row ? tab.files : row.kind === 'file'
                ? tab.files.filter(file => file.fileUri === row.fileUri)
                : removeRowComplement(tab.files, row.id);
            const uris = files.map(file => file.fileUri);
            if (uris.length === 0) {
                return;
            }
            const closed = this.replaceService.closedFiles(uris);
            if (closed.length > 0) {
                const occurrences = countMatches(files);
                const confirmed = await new ConfirmDialog({
                    title: all ? 'Replace All' : 'Replace Selected',
                    msg: `Replace ${occurrences} ${occurrences === 1 ? 'occurrence' : 'occurrences'} in ${uris.length} ${uris.length === 1 ? 'file' : 'files'}? `
                        + `${closed.length} of them ${closed.length === 1 ? 'is' : 'are'} not open in an editor and will be changed on disk.`,
                    ok: 'Replace',
                    cancel: 'Cancel'
                }).open();
                if (!confirmed) {
                    return;
                }
            }
            await this.replaceService.replaceAll(uris, regex, tab.replace, tab.query.regex);
        }
        this.rerun(tab);
        this.update();
    }

    // ------------------------------------------------------------------ widget

    focusList(): void {
        (this.list ?? this.node).focus();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.focusList();
    }

    protected override onResize(msg: Parameters<ReactWidget['onResize']>[0]): void {
        super.onResize(msg);
        this.preview?.layout();
    }

    override dispose(): void {
        this.tabs.forEach(tab => tab.handle?.cancel());
        this.preview?.dispose();
        super.dispose();
    }

    protected onListKey(tab: FindTab, event: React.KeyboardEvent): void {
        const rows = this.rowsOf(tab);
        const index = rows.findIndex(row => row.id === tab.selectedId);
        const row = rows[index];
        let handled = true;
        switch (event.key) {
            case 'ArrowDown':
                this.selectRow(tab, rows[Math.min(rows.length - 1, index + 1)]);
                break;
            case 'ArrowUp':
                this.selectRow(tab, rows[Math.max(0, index - 1)]);
                break;
            case 'ArrowRight':
                if (row?.expandable && !row.expanded) {
                    this.toggle(tab, row, true);
                } else {
                    this.selectRow(tab, rows[index + 1]);
                }
                break;
            case 'ArrowLeft':
                if (row?.expandable && row.expanded) {
                    this.toggle(tab, row, false);
                } else if (row) {
                    const parent = rows.slice(0, index).reverse().find(candidate => candidate.depth < row.depth);
                    this.selectRow(tab, parent);
                }
                break;
            case 'Enter': {
                const occurrence = this.occurrenceOf(tab, row);
                if (row?.kind === 'line' && occurrence) {
                    void this.openOccurrence(occurrence.fileUri, occurrence.match);
                } else if (row) {
                    this.toggle(tab, row);
                }
                break;
            }
            case 'Delete':
            case 'Backspace':
                this.removeSelected(tab);
                break;
            default:
                handled = false;
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    protected render(): React.ReactNode {
        const tab = this.activeTab();
        return (
            <div className='forge-find-window-root'>
                <div className='forge-find-window-tabs' role='tablist'>
                    {this.tabs.map(entry => this.renderTab(entry))}
                </div>
                {tab ? this.renderTabContent(tab) : <div className='forge-find-window-empty'>Use Find in Files and Open in Find Window to keep results here.</div>}
            </div>
        );
    }

    protected renderTab(tab: FindTab): React.ReactNode {
        const active = tab.id === this.activeId;
        return (
            <div key={tab.id} role='tab' aria-selected={active}
                className={`forge-find-window-tab ${active ? 'forge-find-window-tab-active' : ''}`}
                onMouseDown={event => {
                    if (event.button === 1) {
                        this.closeTab(tab);
                    } else {
                        this.activateTab(tab);
                    }
                }}
                title={queryTitle(tab.query, tab.replace)}>
                {tab.pinned && <span className='codicon codicon-pinned forge-find-window-tab-pin' />}
                <span className='forge-find-window-tab-label'>{queryTitle(tab.query, tab.replace)}</span>
                <span className='forge-find-window-tab-count'>{countMatches(tab.files)}</span>
                <span className='codicon codicon-close forge-find-window-tab-close' title='Close tab'
                    onMouseDown={event => {
                        event.stopPropagation();
                        this.closeTab(tab);
                    }} />
            </div>
        );
    }

    protected renderTabContent(tab: FindTab): React.ReactNode {
        const rows = this.rowsOf(tab);
        const selectedIndex = rows.findIndex(row => row.id === tab.selectedId);
        const matches = countMatches(tab.files);
        const summary = tab.error ? tab.error
            : `${matches}${tab.truncated ? '+' : ''} ${matches === 1 ? 'occurrence' : 'occurrences'} in ${tab.files.length} ${tab.files.length === 1 ? 'file' : 'files'}`
            + (tab.searching ? ' (searching…)' : '');
        const button = (icon: string, title: string, action: () => void, on?: boolean): React.ReactNode => (
            <button type='button' className={`forge-find-window-tool ${on ? 'forge-find-toggle-on' : ''}`} title={title} aria-pressed={on}
                onMouseDown={event => event.preventDefault()} onClick={action}>
                <span className={`codicon codicon-${icon}`} />
            </button>
        );
        return (
            <div className='forge-find-window-body'>
                <div className='forge-find-window-toolbar'>
                    {button('refresh', 'Rerun', () => this.rerun(tab))}
                    {button('list-tree', 'Group by Folder', () => {
                        tab.groupByFolder = !tab.groupByFolder;
                        tab.rows = undefined;
                        this.update();
                    }, tab.groupByFolder)}
                    {button('expand-all', 'Expand All', () => this.setAllCollapsed(tab, false))}
                    {button('collapse-all', 'Collapse All', () => this.setAllCollapsed(tab, true))}
                    {button('arrow-up', 'Previous Occurrence', () => void this.step(-1))}
                    {button('arrow-down', 'Next Occurrence', () => void this.step(1))}
                    {button(tab.pinned ? 'pinned' : 'pin', tab.pinned ? 'Unpin Tab' : 'Pin Tab (new searches open in a new tab)', () => {
                        tab.pinned = !tab.pinned;
                        this.update();
                    }, tab.pinned)}
                </div>
                <div className='forge-find-window-results'>
                    {tab.replace !== undefined && (
                        <div className='forge-find-window-replace'>
                            <span className='forge-find-field-label'>Replace with</span>
                            <input className='forge-find-window-replace-input' value={tab.replace} spellCheck={false}
                                onChange={event => {
                                    tab.replace = event.target.value;
                                    this.update();
                                }} />
                            <button type='button' className='forge-find-button' disabled={!tab.selectedId} onClick={() => void this.replaceRows(tab, false)}>Replace Selected</button>
                            <button type='button' className='forge-find-button' disabled={tab.files.length === 0} onClick={() => void this.replaceRows(tab, true)}>Replace All</button>
                        </div>
                    )}
                    <div className='forge-find-window-summary'>{summary}</div>
                    <div className='forge-find-window-tree' ref={node => { this.list = node?.querySelector('.forge-virtual-list') ?? null; }}>
                        <VirtualList
                            count={rows.length}
                            rowHeight={this.rowHeight}
                            scrollToIndex={selectedIndex}
                            tabIndex={0}
                            ariaLabel='Find results'
                            onKeyDown={event => this.onListKey(tab, event)}
                            renderRow={index => this.renderRow(tab, rows[index], index === selectedIndex)} />
                    </div>
                </div>
                <div className='forge-find-window-preview' ref={node => {
                    if (node && !this.preview) {
                        this.preview = new PreviewEditor(this.services, node);
                        this.showPreview(tab);
                    }
                }} />
            </div>
        );
    }

    protected renderRow(tab: FindTab, row: TreeRow, selected: boolean): React.ReactNode {
        const indent = { paddingLeft: `calc(${row.depth} * 16px + 4px)` };
        const chevron = row.expandable
            ? <span className={`forge-icon forge-icon-${row.expanded ? 'chevron-down' : 'chevron-right'} forge-find-window-chevron`}
                onMouseDown={event => {
                    event.stopPropagation();
                    this.toggle(tab, row);
                }} />
            : <span className='forge-find-window-chevron' />;
        let content: React.ReactNode;
        if (row.kind === 'line' && row.match) {
            const text = rowText(row.match);
            content = (
                <>
                    <span className='forge-find-window-line-number'>{row.match.line}</span>
                    <HighlightedText text={text.text} start={text.highlightStart} end={text.highlightEnd} />
                </>
            );
        } else if (row.kind === 'file' && row.fileUri) {
            content = (
                <>
                    <span className={`forge-find-row-icon ${this.services.labelProvider.getIcon(new URI(row.fileUri)) || 'file-icon'}`} />
                    <span className='forge-find-window-label'>{row.label}</span>
                    {row.detail && <span className='forge-find-window-detail'>{row.detail}</span>}
                    <span className='forge-find-window-count'>{row.count}</span>
                </>
            );
        } else {
            content = (
                <>
                    <span className='forge-icon forge-icon-project' />
                    <span className='forge-find-window-label'>{row.label}</span>
                    <span className='forge-find-window-count'>{row.count}</span>
                </>
            );
        }
        return (
            <div className={`forge-find-window-row forge-find-window-row-${row.kind} ${selected ? 'forge-find-window-row-selected' : ''}`}
                style={indent} role='treeitem' aria-selected={selected} aria-expanded={row.expandable ? row.expanded : undefined}
                onMouseDown={() => this.selectRow(tab, row)}
                onDoubleClick={() => {
                    const occurrence = this.occurrenceOf(tab, row);
                    if (row.kind === 'line' && occurrence) {
                        void this.openOccurrence(occurrence.fileUri, occurrence.match);
                    } else {
                        this.toggle(tab, row);
                    }
                }}>
                {chevron}
                {content}
            </div>
        );
    }
}

/** Files under a folder row (for Replace Selected on a folder). */
function removeRowComplement(files: readonly FileMatches[], folderRowId: string): FileMatches[] {
    const remaining = new Set(removeRow(files, folderRowId).map(file => file.fileUri));
    return files.filter(file => !remaining.has(file.fileUri));
}
