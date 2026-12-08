import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Message } from '@theia/core/shared/@lumino/messaging';
import { Widget } from '@theia/core/shared/@lumino/widgets';
import { BaseWidget } from '@theia/core/lib/browser/widgets/widget';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { StatefulWidget } from '@theia/core/lib/browser/shell/shell-layout-restorer';
import { LabelProvider, URIIconReference } from '@theia/core/lib/browser/label-provider';
import { open, OpenerService } from '@theia/core/lib/browser/opener-service';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { Navigatable } from '@theia/core/lib/browser/navigatable-types';
import { CommandService } from '@theia/core/lib/common/command';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { MenuPath } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { SelectionService } from '@theia/core/lib/common/selection-service';
import URI from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileChangeType, FileOperation } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceCommandContribution } from '@theia/workspace/lib/browser/workspace-commands';
import { ForgeMeasure } from '@forge/core';
import { excludedNamesFromGlobs } from '../common/files-exclude.js';
import { gitStatusColor } from '../common/git-status.js';
import { findMatchingRow, matchSpeedSearch } from '../common/speed-search.js';
import {
    applyPlan, chainOf, DirEntry, FlatRow, flatten, isEqualOrDescendant, isRowExpanded, parentPath, PathChange, pathDepth,
    planChanges, ProjectTreeModel, TreeNode
} from '../common/tree-model.js';
import { DirListing, EntryKindCode, ForgeTreeServer } from '../common/tree-protocol.js';
import { GitStatusSource } from './git-status-source.js';
import { RowView, VirtualTreeView } from './virtual-tree-view.js';

export const PROJECT_TREE_WIDGET_ID = 'forge-project-tree';

/** Context menu of the tree; groups are listed in {@link ProjectTreeMenus}. */
export const PROJECT_TREE_CONTEXT_MENU: MenuPath = ['forge-project-tree-context-menu'];

/** MIME type of tree paths dragged inside the tree. */
const TREE_DRAG_MIME = 'application/vnd.forge.tree-paths';
/** Above this many additions to one folder in a watcher batch the folder is simply read again. */
const MAX_ADDS_PER_FOLDER = 200;
const FILE_EVENT_BATCH_MS = 30;
const MAX_COMPACT_CHAIN = 32;
/** Subfolders of a just expanded folder are read ahead (to compact chains) only up to this many. */
const MAX_PREFETCH_FOLDERS = 50;
const KIND_DIR = EntryKindCode.Dir.charCodeAt(0);

interface ProjectTreeState {
    readonly expanded?: string[];
    readonly compact?: boolean;
    readonly autoscroll?: boolean;
}

interface ElectronFileApi {
    getPathForFile(file: File): string;
}

function electronFileApi(): ElectronFileApi | undefined {
    const candidate = (window as unknown as { electronTheiaCore?: Partial<ElectronFileApi> }).electronTheiaCore;
    return candidate && typeof candidate.getPathForFile === 'function' ? candidate as ElectronFileApi : undefined;
}

/**
 * The Project tool window: a virtualized, lazily loaded file tree (WebStorm look and behaviour).
 * The pure logic lives in common/ (model, flattening, change planning, speed search); this class
 * adapts it to Theia: workspace root, file events, opening files, selection, menus, drag and drop.
 *
 * DOM contract used by benchmarks: root `#forge-project-tree`, rows `[role=treeitem]` with
 * `data-path` (root-relative POSIX path) and `aria-expanded` on folders; a click on a folder row
 * toggles it; every expand records the `forge:tree-expand` measure.
 */
@injectable()
export class ProjectTreeWidget extends BaseWidget implements StatefulWidget {

    @inject(ForgeTreeServer) protected readonly server!: ForgeTreeServer;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(WorkspaceCommandContribution) protected readonly workspaceCommands!: WorkspaceCommandContribution;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(LabelProvider) protected readonly labelProvider!: LabelProvider;
    @inject(OpenerService) protected readonly openerService!: OpenerService;
    @inject(SelectionService) protected readonly selectionService!: SelectionService;
    @inject(ContextMenuRenderer) protected readonly contextMenuRenderer!: ContextMenuRenderer;
    @inject(GitStatusSource) protected readonly git!: GitStatusSource;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(CommandService) protected readonly commands!: CommandService;

    protected readonly scroller: HTMLElement;
    protected readonly speedSearchElement: HTMLElement;
    protected readonly emptyElement: HTMLElement;
    protected readonly view: VirtualTreeView;

    protected rootUri: URI | undefined;
    protected rootFsPath: string | undefined;
    protected model: ProjectTreeModel | undefined;
    protected readonly rootDisposables = new DisposableCollection();

    protected rows: FlatRow[] = [];
    /** Row index by path; nodes inside a compacted chain map to the chain's row. */
    protected rowIndex = new Map<string, number>();
    protected readonly selection = new Set<string>();
    protected focusPath: string | undefined;
    protected anchorPath: string | undefined;
    protected dropTargetPath: string | undefined;
    protected query = '';

    protected compactValue = true;
    protected autoscrollValue = false;
    protected pendingExpanded: string[] = [];
    protected excludedNames = new Set<string>();

    protected readonly loading = new Map<string, Promise<void>>();
    protected readonly iconCache = new Map<string, string>();
    protected pendingChanges: PathChange[] = [];
    protected changeTimer: ReturnType<typeof setTimeout> | undefined;
    protected renderScheduled = false;

    protected readonly onDidChangeOptionsEmitter = new Emitter<void>();
    /** Fires when compact mode or autoscroll is toggled (toolbar toggled state). */
    readonly onDidChangeOptions: Event<void> = this.onDidChangeOptionsEmitter.event;

    constructor() {
        super();
        this.node.classList.add('forge-project-tree');
        this.scroller = document.createElement('div');
        this.scroller.className = 'forge-tree-scroller';
        this.scroller.tabIndex = 0;
        this.scroller.setAttribute('role', 'tree');
        this.scroller.setAttribute('aria-label', 'Project');
        this.speedSearchElement = document.createElement('div');
        this.speedSearchElement.className = 'forge-tree-speed-search';
        this.speedSearchElement.hidden = true;
        this.emptyElement = document.createElement('div');
        this.emptyElement.className = 'forge-tree-empty';
        this.emptyElement.hidden = true;
        this.node.append(this.scroller, this.speedSearchElement, this.emptyElement);
        this.view = new VirtualTreeView(this.scroller, {
            rowCount: () => this.rows.length,
            rowView: index => this.rowView(index)
        });
    }

    @postConstruct()
    protected init(): void {
        this.id = PROJECT_TREE_WIDGET_ID;
        this.title.label = 'Project';
        this.title.caption = 'Project';
        this.title.iconClass = 'forge-icon forge-icon-project';
        this.title.closable = false;
        this.addClass('forge-project-tree');
        this.toDispose.pushAll([
            this.rootDisposables,
            this.onDidChangeOptionsEmitter,
            this.workspace.onWorkspaceChanged(roots => this.setRoot(roots[0]?.resource)),
            this.fileService.onDidFilesChange(event => this.queueChanges(event.changes.map(change => ({
                resource: change.resource,
                type: change.type === FileChangeType.ADDED ? 'added' as const : change.type === FileChangeType.DELETED ? 'deleted' as const : 'updated' as const
            })))),
            this.fileService.onDidRunOperation(event => {
                if (event.isOperation(FileOperation.DELETE)) {
                    this.queueChanges([{ resource: event.resource, type: 'deleted' }]);
                } else if (event.target) {
                    const changes: { resource: URI; type: 'added' | 'deleted'; isDir?: boolean }[] = [];
                    if (event.isOperation(FileOperation.MOVE)) {
                        changes.push({ resource: event.resource, type: 'deleted' });
                    }
                    changes.push({ resource: event.target.resource, type: 'added', isDir: event.target.isDirectory });
                    this.queueChanges(changes);
                }
            }),
            this.workspaceCommands.onDidCreateNewFile(event => this.revealUri(event.uri, { select: true, center: false })),
            this.workspaceCommands.onDidCreateNewFolder(event => this.revealUri(event.uri, { select: true, center: false })),
            this.git.onDidChange(root => {
                if (this.rootUri && root.isEqual(this.rootUri)) {
                    this.view.invalidate();
                    this.scheduleRender();
                }
            }),
            this.labelProvider.onDidChange(() => {
                this.iconCache.clear();
                this.view.invalidate();
                this.scheduleRender();
            }),
            this.preferences.onPreferenceChanged(change => {
                if (change.preferenceName === 'files.exclude') {
                    this.updateExcludes(true);
                }
            }),
            this.shell.onDidChangeCurrentWidget(() => this.autoscrollFromSource()),
            this.shell.onDidChangeActiveWidget(() => this.autoscrollFromSource())
        ]);
        this.updateExcludes(false);
        this.installListeners();
        this.workspace.roots.then(roots => this.setRoot(roots[0]?.resource));
    }

    // ---------------------------------------------------------------- options

    get compact(): boolean {
        return this.compactValue;
    }

    set compact(value: boolean) {
        if (this.compactValue !== value) {
            this.compactValue = value;
            this.refresh();
            this.onDidChangeOptionsEmitter.fire();
        }
    }

    get autoscroll(): boolean {
        return this.autoscrollValue;
    }

    set autoscroll(value: boolean) {
        if (this.autoscrollValue !== value) {
            this.autoscrollValue = value;
            this.onDidChangeOptionsEmitter.fire();
            if (value) {
                this.selectOpenedFile();
            }
        }
    }

    // ---------------------------------------------------------------- state

    storeState(): ProjectTreeState {
        return {
            expanded: this.model ? this.model.expandedPaths() : this.pendingExpanded,
            compact: this.compactValue,
            autoscroll: this.autoscrollValue
        };
    }

    restoreState(oldState: object): void {
        const state = oldState as ProjectTreeState;
        if (typeof state.compact === 'boolean') {
            this.compactValue = state.compact;
        }
        if (typeof state.autoscroll === 'boolean') {
            this.autoscrollValue = state.autoscroll;
        }
        if (Array.isArray(state.expanded)) {
            const expanded = state.expanded.filter((path): path is string => typeof path === 'string' && path.length > 0);
            if (this.model?.root.children) {
                this.restoreExpanded(expanded).catch(error => console.warn('Forge tree: could not restore expanded folders', error));
            } else {
                this.pendingExpanded = expanded;
            }
        }
    }

    // ---------------------------------------------------------------- root and loading

    get root(): URI | undefined {
        return this.rootUri;
    }

    protected async setRoot(root: URI | undefined): Promise<void> {
        if (root?.toString() === this.rootUri?.toString() && (root || !this.model)) {
            if (!root) {
                this.showEmpty();
            }
            return;
        }
        this.rootDisposables.dispose();
        this.loading.clear();
        this.selection.clear();
        this.focusPath = undefined;
        this.anchorPath = undefined;
        this.rootUri = root;
        this.rootFsPath = root ? FileUri.fsPath(root) : undefined;
        this.model = root ? new ProjectTreeModel(root.path.base) : undefined;
        this.title.label = root ? root.path.base : 'Project';
        this.title.caption = root ? `Project: ${this.rootFsPath}` : 'Project';
        if (!root) {
            this.rows = [];
            this.rowIndex.clear();
            this.showEmpty();
            this.view.render();
            return;
        }
        this.emptyElement.hidden = true;
        this.rootDisposables.push(this.git.track(root));
        await this.loadDirs(['']);
        const pending = this.pendingExpanded;
        this.pendingExpanded = [];
        this.refresh();
        if (pending.length > 0) {
            await this.restoreExpanded(pending);
        }
        if (this.model) {
            this.prefetchChains(this.model.root);
        }
        this.autoscrollFromSource();
    }

    protected showEmpty(): void {
        this.emptyElement.hidden = false;
        if (!this.emptyElement.firstChild) {
            const text = document.createElement('div');
            text.textContent = 'No folder is open';
            const button = document.createElement('button');
            button.className = 'theia-button forge-tree-open-folder';
            button.textContent = 'Open Folder…';
            button.addEventListener('click', () => this.commands.executeCommand('workspace:openFolder'));
            this.emptyElement.append(text, button);
        }
    }

    protected async restoreExpanded(paths: string[]): Promise<void> {
        const model = this.model;
        if (!model) {
            return;
        }
        const sorted = [...paths].sort((a, b) => pathDepth(a) - pathDepth(b));
        await this.loadDirs(sorted.filter(path => !model.isLoaded(path)));
        for (const path of sorted) {
            model.setExpanded(path, true);
        }
        this.refresh();
    }

    protected updateExcludes(reload: boolean): void {
        this.excludedNames = excludedNamesFromGlobs(this.preferences.get('files.exclude'));
        if (reload && this.model) {
            const loaded = this.model.loadedPaths();
            this.loadDirs(loaded, true).then(() => this.refresh());
        }
    }

    /**
     * Reads folders in the backend (one round trip) and applies the listings parents first.
     * Folders already being read are not requested twice; `force` reads loaded ones again.
     */
    protected async loadDirs(paths: string[], force = true): Promise<void> {
        const model = this.model;
        const rootFsPath = this.rootFsPath;
        if (!model || !rootFsPath || paths.length === 0) {
            return;
        }
        const waitFor: Promise<void>[] = [];
        const request: string[] = [];
        for (const path of paths) {
            const inFlight = this.loading.get(path);
            if (inFlight) {
                waitFor.push(inFlight);
            } else if (force || !model.isLoaded(path)) {
                request.push(path);
            }
        }
        if (request.length > 0) {
            const promise = this.server.readDirs(rootFsPath, request).then(listings => {
                if (model === this.model) {
                    this.applyListings(model, listings);
                }
            }).finally(() => {
                for (const path of request) {
                    if (this.loading.get(path) === promise) {
                        this.loading.delete(path);
                    }
                }
            });
            for (const path of request) {
                this.loading.set(path, promise);
            }
            waitFor.push(promise);
        }
        await Promise.all(waitFor);
    }

    protected applyListings(model: ProjectTreeModel, listings: DirListing[]): void {
        const sorted = [...listings].sort((a, b) => pathDepth(a.path) - pathDepth(b.path));
        const excluded = this.excludedNames;
        for (const listing of sorted) {
            if (listing.error) {
                if (listing.path && listing.error === 'ENOENT') {
                    model.remove(listing.path);
                } else {
                    model.setChildren(listing.path, []);
                }
                continue;
            }
            const names = listing.names;
            const kinds = listing.kinds;
            const entries: DirEntry[] = [];
            for (let index = 0; index < names.length; index++) {
                const name = names[index];
                if (excluded.size === 0 || !excluded.has(name)) {
                    entries.push({ name, isDir: kinds.charCodeAt(index) === KIND_DIR });
                }
            }
            model.setChildren(listing.path, entries);
        }
    }

    // ---------------------------------------------------------------- incremental updates

    protected relativePath(resource: URI): string | undefined {
        if (!this.rootUri) {
            return undefined;
        }
        const relative = this.rootUri.relative(resource);
        return relative === undefined ? undefined : relative.toString();
    }

    protected queueChanges(changes: { resource: URI; type: PathChange['type']; isDir?: boolean }[]): void {
        if (!this.model) {
            return;
        }
        for (const change of changes) {
            if (change.type === 'updated') {
                continue;
            }
            const path = this.relativePath(change.resource);
            if (path) {
                this.pendingChanges.push({ path, type: change.type, isDir: change.isDir });
            }
        }
        if (this.pendingChanges.length > 0 && !this.changeTimer) {
            this.changeTimer = setTimeout(() => {
                this.changeTimer = undefined;
                this.flushChanges().catch(error => console.warn('Forge tree: could not apply file changes', error));
            }, FILE_EVENT_BATCH_MS);
        }
    }

    protected async flushChanges(): Promise<void> {
        const model = this.model;
        const rootFsPath = this.rootFsPath;
        const changes = this.pendingChanges;
        this.pendingChanges = [];
        if (!model || !rootFsPath || changes.length === 0) {
            return;
        }
        const plan = planChanges(model, changes, {
            maxAddsPerFolder: MAX_ADDS_PER_FOLDER,
            isExcluded: name => this.excludedNames.has(name)
        });
        const unknown = plan.added.filter(entry => entry.isDir === undefined).map(entry => entry.path);
        const kinds = new Map<string, boolean>();
        if (unknown.length > 0) {
            const codes = await this.server.stat(rootFsPath, unknown);
            unknown.forEach((path, index) => {
                const code = codes.charAt(index);
                if (code === EntryKindCode.Dir || code === EntryKindCode.File) {
                    kinds.set(path, code === EntryKindCode.Dir);
                }
            });
        }
        if (model !== this.model) {
            return;
        }
        let changed = applyPlan(model, plan, kinds);
        if (plan.reload.length > 0) {
            await this.loadDirs(plan.reload);
            changed = true;
        }
        if (changed) {
            this.refresh();
        }
    }

    // ---------------------------------------------------------------- rows

    /** Rebuilds the row list from the model and paints synchronously. */
    protected refresh(): void {
        this.rows = this.model ? flatten(this.model, { compact: this.compactValue }) : [];
        const index = new Map<string, number>();
        for (let i = 0; i < this.rows.length; i++) {
            const row = this.rows[i];
            index.set(row.node.path, i);
            if (row.head !== row.node) {
                for (let node: TreeNode | undefined = row.node.parent; node && node !== row.head.parent; node = node.parent) {
                    index.set(node.path, i);
                }
            }
        }
        this.rowIndex = index;
        this.normalizeSelection();
        this.view.render();
    }

    /** Selection and focus follow rows: chain members map to the chain row, vanished paths drop. */
    protected normalizeSelection(): void {
        const normalized = new Set<string>();
        for (const path of this.selection) {
            const index = this.rowIndex.get(path);
            if (index !== undefined) {
                normalized.add(this.rows[index].node.path);
            }
        }
        if (normalized.size !== this.selection.size || [...normalized].some(path => !this.selection.has(path))) {
            this.selection.clear();
            normalized.forEach(path => this.selection.add(path));
        }
        if (this.focusPath !== undefined) {
            const focusIndex = this.indexOfPathOrAncestor(this.focusPath);
            this.focusPath = focusIndex >= 0 ? this.rows[focusIndex].node.path : undefined;
        }
    }

    protected indexOfPathOrAncestor(path: string): number {
        for (let current = path; ; current = parentPath(current)) {
            const index = this.rowIndex.get(current);
            if (index !== undefined) {
                return index;
            }
            if (!current) {
                return -1;
            }
        }
    }

    protected scheduleRender(): void {
        if (!this.renderScheduled) {
            this.renderScheduled = true;
            requestAnimationFrame(() => {
                this.renderScheduled = false;
                this.view.render();
            });
        }
    }

    protected rowView(index: number): RowView {
        const row = this.rows[index];
        const node = row.node;
        const path = node.path;
        const matches = this.query ? matchSpeedSearch(this.query, row.label) : undefined;
        return {
            path,
            label: row.label,
            depth: row.depth,
            isDir: node.isDir,
            expanded: isRowExpanded(row),
            selected: this.selection.has(path),
            focused: this.focusPath === path,
            iconClass: this.iconOf(node),
            gitColor: this.rootUri ? gitStatusColor(this.git.getStatus(this.rootUri, path)) : undefined,
            matches,
            dropTarget: this.dropTargetPath === path
        };
    }

    /** File icon of the current icon theme (plugin icon themes included), cached per name. */
    protected iconOf(node: TreeNode): string {
        const key = `${node.isDir ? 'd' : 'f'}:${node.name}`;
        let icon = this.iconCache.get(key);
        if (icon === undefined && this.rootUri) {
            const reference = URIIconReference.create(node.isDir ? 'folder' : 'file', this.rootUri.resolve(node.path));
            icon = this.labelProvider.getIcon(reference) || (node.isDir ? 'codicon codicon-folder' : 'codicon codicon-file');
            this.iconCache.set(key, icon);
        }
        return icon ?? '';
    }

    uriOf(path: string): URI | undefined {
        return this.rootUri ? (path ? this.rootUri.resolve(path) : this.rootUri) : undefined;
    }

    /** Selected URIs in row order; the root when nothing is selected. */
    selectedUris(): URI[] {
        const paths = this.rows.filter(row => this.selection.has(row.node.path)).map(row => row.node.path);
        const uris = paths.map(path => this.uriOf(path)).filter((uri): uri is URI => !!uri);
        if (uris.length === 0 && this.rootUri) {
            return [this.rootUri];
        }
        return uris;
    }

    // ---------------------------------------------------------------- expand / collapse

    protected measureExpand(start: number): void {
        requestAnimationFrame(() => {
            // After the frame with the new rows was produced: a task queued from rAF runs after paint.
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                const end = performance.now();
                try {
                    performance.measure(ForgeMeasure.TreeExpand, { start: Math.min(start, end), end });
                } catch (error) {
                    console.warn('Forge tree: could not record the expand measure', error);
                }
            };
            channel.port2.postMessage(undefined);
        });
    }

    /** Expands or collapses a folder row; `start` is the triggering event's timestamp. */
    async toggleRow(row: FlatRow, start?: number): Promise<void> {
        if (!row.node.isDir) {
            return;
        }
        if (isRowExpanded(row)) {
            this.collapseRow(row);
        } else {
            await this.expandRow(row, start);
        }
    }

    protected collapseRow(row: FlatRow): void {
        for (const node of chainOf(row)) {
            node.expanded = false;
        }
        if (this.focusPath && this.focusPath !== row.node.path && isEqualOrDescendant(this.focusPath, row.node.path)) {
            this.focusPath = row.node.path;
        }
        this.refresh();
    }

    async expandRow(row: FlatRow, start = performance.now()): Promise<void> {
        const tail = row.node;
        if (!tail.isDir) {
            return;
        }
        for (const node of chainOf(row)) {
            node.expanded = true;
        }
        const cached = !!tail.children;
        if (!cached) {
            await this.loadDirs([tail.path]);
        }
        await this.extendCompactChain(tail);
        this.refresh();
        this.measureExpand(start);
        if (cached) {
            // Shown from memory at once; read again in the background in case the watcher missed something.
            this.loadDirs([tail.path]).then(() => this.refresh(), () => undefined);
        }
        this.prefetchChains(tail);
    }

    /**
     * Compact middle packages for folders not expanded yet: reads their subfolders ahead (one
     * batched round trip per chain level), so "src/main/java" shows as one row before it is opened.
     */
    protected prefetchChains(parent: TreeNode): void {
        if (!this.compactValue || !parent.children) {
            return;
        }
        const model = this.model;
        const rootFsPath = this.rootFsPath;
        const run = async () => {
            let candidates = parent.children!.filter(child => child.isDir && !child.children);
            if (!model || !rootFsPath || candidates.length === 0 || candidates.length > MAX_PREFETCH_FOLDERS) {
                return;
            }
            let compacted = false;
            for (let level = 0; level < MAX_COMPACT_CHAIN && candidates.length > 0 && model === this.model; level++) {
                // A peek: only folders with at most one entry come back, big folders stay unread.
                const listings = await this.server.readDirs(rootFsPath, candidates.map(node => node.path), { maxEntries: 1 });
                if (model !== this.model) {
                    return;
                }
                this.applyListings(model, listings.filter(listing => !listing.truncated && !listing.error && !model.isLoaded(listing.path)));
                const next: TreeNode[] = [];
                for (const node of candidates) {
                    const children = node.children;
                    if (children && children.length === 1 && children[0].isDir) {
                        compacted = true;
                        if (!children[0].children) {
                            next.push(children[0]);
                        }
                    }
                }
                candidates = next;
            }
            if (compacted && model === this.model) {
                this.refresh();
            }
        };
        run().catch(error => console.warn('Forge tree: prefetch failed', error));
    }

    /** Compact middle packages: keeps reading single child folders so the chain shows in one row. */
    protected async extendCompactChain(start: TreeNode): Promise<void> {
        if (!this.compactValue) {
            return;
        }
        let tail = start;
        for (let step = 0; step < MAX_COMPACT_CHAIN; step++) {
            const children = tail.children;
            if (!children || children.length !== 1 || !children[0].isDir) {
                return;
            }
            const next = children[0];
            next.expanded = true;
            if (!next.children) {
                await this.loadDirs([next.path]);
            }
            tail = next;
        }
    }

    /** Reads every loaded folder again (manual refresh). */
    async reload(): Promise<void> {
        if (this.model) {
            await this.loadDirs(this.model.loadedPaths());
            this.refresh();
        }
    }

    collapseAll(): void {
        this.model?.collapseAll();
        this.scroller.scrollTop = 0;
        this.refresh();
    }

    // ---------------------------------------------------------------- reveal / autoscroll

    async revealUri(uri: URI, options: { select: boolean; center: boolean }): Promise<boolean> {
        const path = this.relativePath(uri);
        if (path === undefined || !this.model) {
            return false;
        }
        return this.revealPath(path, options);
    }

    protected async revealPath(path: string, options: { select: boolean; center: boolean }): Promise<boolean> {
        const model = this.model;
        if (!model) {
            return false;
        }
        const ancestors: string[] = [];
        for (let current = parentPath(path); current; current = parentPath(current)) {
            ancestors.unshift(current);
        }
        await this.loadDirs(['', ...ancestors].filter(dir => !model.isLoaded(dir)), false);
        if (path && !model.get(path) && model.isLoaded(parentPath(path))) {
            // Created a moment ago: the watcher event may not be here yet.
            await this.loadDirs([parentPath(path)]);
        }
        if (model !== this.model) {
            return false;
        }
        for (const dir of ancestors) {
            model.setExpanded(dir, true);
        }
        this.refresh();
        const index = this.rowIndex.get(path);
        if (index === undefined) {
            return false;
        }
        if (options.select) {
            this.selectOnly(this.rows[index].node.path);
        }
        this.view.reveal(index, options.center);
        this.view.render();
        return true;
    }

    protected currentEditorUri(): URI | undefined {
        const widget = this.shell.currentWidget;
        return Navigatable.is(widget) ? widget.getResourceUri() : undefined;
    }

    protected autoscrollFromSource(): void {
        if (this.autoscrollValue) {
            this.selectOpenedFile();
        }
    }

    /** Selects the file of the current editor (the toolbar's "Select Opened File"). */
    selectOpenedFile(): void {
        const uri = this.currentEditorUri();
        if (uri && this.rootUri?.isEqualOrParent(uri)) {
            const path = this.relativePath(uri);
            if (path !== undefined && this.focusPath === path && this.selection.size === 1 && this.selection.has(path)) {
                return;
            }
            this.revealUri(uri, { select: true, center: true }).catch(error => console.warn('Forge tree: reveal failed', error));
        }
    }

    // ---------------------------------------------------------------- selection

    protected hasFocus(): boolean {
        const active = this.node.ownerDocument.activeElement;
        return !!active && this.node.contains(active);
    }

    protected selectionChanged(): void {
        if (this.hasFocus()) {
            this.publishSelection();
        }
        this.view.render();
    }

    /** Hands the selection to Theia so file commands (rename, delete, copy path…) act on it. */
    publishSelection(): void {
        this.selectionService.selection = this.selectedUris().map(uri => ({ uri }));
    }

    selectOnly(path: string): void {
        this.selection.clear();
        this.selection.add(path);
        this.focusPath = path;
        this.anchorPath = path;
        this.selectionChanged();
    }

    protected toggleSelected(path: string): void {
        if (this.selection.has(path)) {
            this.selection.delete(path);
        } else {
            this.selection.add(path);
        }
        this.focusPath = path;
        this.anchorPath = path;
        this.selectionChanged();
    }

    protected selectRange(toIndex: number): void {
        const anchorIndex = this.anchorPath !== undefined ? this.rowIndex.get(this.anchorPath) ?? toIndex : toIndex;
        const [from, to] = anchorIndex <= toIndex ? [anchorIndex, toIndex] : [toIndex, anchorIndex];
        this.selection.clear();
        for (let index = from; index <= to; index++) {
            this.selection.add(this.rows[index].node.path);
        }
        this.focusPath = this.rows[toIndex].node.path;
        this.selectionChanged();
    }

    protected focusedIndex(): number {
        return this.focusPath !== undefined ? this.rowIndex.get(this.focusPath) ?? -1 : -1;
    }

    protected moveFocus(index: number, extend: boolean): void {
        if (this.rows.length === 0) {
            return;
        }
        const target = Math.max(0, Math.min(this.rows.length - 1, index));
        if (extend) {
            this.selectRange(target);
        } else {
            this.selectOnly(this.rows[target].node.path);
        }
        this.view.reveal(target);
        this.view.render();
    }

    // ---------------------------------------------------------------- opening

    protected openRow(row: FlatRow): void {
        const uri = this.uriOf(row.node.path);
        if (uri) {
            open(this.openerService, uri, { mode: 'activate' }).catch(error => this.messages.error(`Cannot open ${uri.path.base}: ${error}`));
        }
    }

    // ---------------------------------------------------------------- speed search

    protected setQuery(query: string): void {
        this.query = query;
        this.speedSearchElement.hidden = query.length === 0;
        this.speedSearchElement.textContent = query;
        if (query) {
            const from = Math.max(0, this.focusedIndex());
            const match = findMatchingRow(this.rows.length, index => this.rows[index].label, query, from, 1, true);
            this.speedSearchElement.classList.toggle('forge-tree-speed-search-no-match', match < 0);
            if (match >= 0) {
                this.selectOnly(this.rows[match].node.path);
                this.view.reveal(match, true);
            }
        }
        this.view.invalidate();
        this.view.render();
    }

    protected nextMatch(direction: 1 | -1): void {
        const match = findMatchingRow(this.rows.length, index => this.rows[index].label, this.query, Math.max(0, this.focusedIndex()), direction, false);
        if (match >= 0) {
            this.moveFocus(match, false);
        }
    }

    // ---------------------------------------------------------------- DOM events

    protected installListeners(): void {
        const scroller = this.scroller;
        const listen = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void): void => {
            scroller.addEventListener(type, listener);
            this.toDispose.push({ dispose: () => scroller.removeEventListener(type, listener) });
        };
        listen('scroll', () => this.scheduleRender());
        listen('click', event => this.onClick(event));
        listen('dblclick', event => this.onDoubleClick(event));
        listen('keydown', event => this.onKeyDown(event));
        listen('contextmenu', event => this.onContextMenu(event));
        listen('focusin', () => this.publishSelection());
        listen('focusout', event => {
            if (!(event.relatedTarget instanceof Node && this.node.contains(event.relatedTarget)) && this.query) {
                this.setQuery('');
            }
        });
        listen('dragstart', event => this.onDragStart(event));
        listen('dragover', event => this.onDragOver(event));
        listen('dragleave', event => {
            if (!(event.relatedTarget instanceof Node && scroller.contains(event.relatedTarget))) {
                this.setDropTarget(undefined);
            }
        });
        listen('drop', event => this.onDrop(event));
        listen('dragend', () => this.setDropTarget(undefined));
    }

    protected onClick(event: MouseEvent): void {
        const index = this.view.indexAt(event.target);
        if (index < 0) {
            return;
        }
        const row = this.rows[index];
        const multi = event.metaKey || event.ctrlKey;
        if (event.shiftKey) {
            this.selectRange(index);
            return;
        }
        if (multi) {
            this.toggleSelected(row.node.path);
            return;
        }
        this.selectOnly(row.node.path);
        // The second click of a double click must not undo the first toggle.
        if (row.node.isDir && event.detail < 2) {
            this.toggleRow(row, event.timeStamp).catch(error => console.warn('Forge tree: toggle failed', error));
        }
    }

    protected onDoubleClick(event: MouseEvent): void {
        const index = this.view.indexAt(event.target);
        if (index >= 0 && !this.rows[index].node.isDir) {
            this.openRow(this.rows[index]);
        }
    }

    protected onKeyDown(event: KeyboardEvent): void {
        if (event.isComposing) {
            return;
        }
        const index = this.focusedIndex();
        const row = index >= 0 ? this.rows[index] : undefined;
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
        let handled = true;
        switch (event.key) {
            case 'ArrowDown':
                if (this.query) {
                    this.nextMatch(1);
                } else {
                    this.moveFocus(index + 1, event.shiftKey);
                }
                break;
            case 'ArrowUp':
                if (this.query) {
                    this.nextMatch(-1);
                } else {
                    this.moveFocus(index < 0 ? 0 : index - 1, event.shiftKey);
                }
                break;
            case 'ArrowRight':
                if (row?.node.isDir) {
                    if (!isRowExpanded(row)) {
                        this.expandRow(row, event.timeStamp).catch(error => console.warn('Forge tree: expand failed', error));
                    } else if (index + 1 < this.rows.length && this.rows[index + 1].depth > row.depth) {
                        this.moveFocus(index + 1, false);
                    }
                }
                break;
            case 'ArrowLeft':
                if (row) {
                    if (row.node.isDir && isRowExpanded(row)) {
                        this.collapseRow(row);
                    } else {
                        const parentIndex = this.rowIndex.get(row.head.parent?.path ?? '');
                        if (parentIndex !== undefined && row.head.parent?.path) {
                            this.moveFocus(parentIndex, false);
                        }
                    }
                }
                break;
            case 'Enter':
                if (row) {
                    if (row.node.isDir) {
                        this.toggleRow(row, event.timeStamp).catch(error => console.warn('Forge tree: toggle failed', error));
                    } else {
                        this.openRow(row);
                    }
                }
                if (this.query) {
                    this.setQuery('');
                }
                break;
            case 'Home':
                this.moveFocus(0, event.shiftKey);
                break;
            case 'End':
                this.moveFocus(this.rows.length - 1, event.shiftKey);
                break;
            case 'PageDown':
                this.moveFocus(index + this.view.pageSize(), event.shiftKey);
                break;
            case 'PageUp':
                this.moveFocus(index - this.view.pageSize(), event.shiftKey);
                break;
            case 'Escape':
                if (this.query) {
                    this.setQuery('');
                } else {
                    // Unhandled: the keymap returns focus to the editor (WebStorm Esc).
                    handled = false;
                }
                break;
            case 'Backspace':
                if (this.query && plain) {
                    this.setQuery(this.query.slice(0, -1));
                } else {
                    handled = false;
                }
                break;
            case 'Delete':
                if (plain && this.selection.size > 0) {
                    this.commands.executeCommand('file.delete').catch(error => console.warn('Forge tree: delete failed', error));
                } else {
                    handled = false;
                }
                break;
            default:
                if (plain && event.key.length === 1 && (this.query || event.key !== ' ')) {
                    this.setQuery(this.query + event.key);
                } else {
                    handled = false;
                }
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    protected onContextMenu(event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        const index = this.view.indexAt(event.target);
        if (index >= 0) {
            const path = this.rows[index].node.path;
            if (!this.selection.has(path)) {
                this.selectOnly(path);
            }
        } else {
            this.selection.clear();
            this.focusPath = undefined;
            this.view.render();
        }
        this.scroller.focus();
        this.publishSelection();
        this.contextMenuRenderer.render({
            menuPath: PROJECT_TREE_CONTEXT_MENU,
            anchor: { x: event.clientX, y: event.clientY },
            context: this.scroller
        });
    }

    // ---------------------------------------------------------------- drag and drop

    protected onDragStart(event: DragEvent): void {
        const index = this.view.indexAt(event.target);
        if (index < 0 || !event.dataTransfer) {
            return;
        }
        const path = this.rows[index].node.path;
        if (!this.selection.has(path)) {
            this.selectOnly(path);
        }
        const paths = this.rows.filter(row => this.selection.has(row.node.path)).map(row => row.node.path);
        const uris = paths.map(selected => this.uriOf(selected)).filter((uri): uri is URI => !!uri);
        event.dataTransfer.setData(TREE_DRAG_MIME, JSON.stringify(paths));
        event.dataTransfer.setData('text/plain', uris.map(uri => FileUri.fsPath(uri)).join('\n'));
        // Dropping on the editor area opens the files.
        ApplicationShell.setDraggedEditorUris(event.dataTransfer, uris);
        event.dataTransfer.effectAllowed = 'copyMove';
    }

    /** Folder a drop at this event lands in: the folder row, the parent of a file row, else the root. */
    protected dropFolderAt(event: DragEvent): string {
        const index = this.view.indexAtClientY(event.clientY);
        if (index < 0) {
            return '';
        }
        const row = this.rows[index];
        return row.node.isDir ? row.node.path : parentPath(row.head.path);
    }

    protected isInternalDrag(event: DragEvent): boolean {
        return !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(TREE_DRAG_MIME);
    }

    protected onDragOver(event: DragEvent): void {
        if (!event.dataTransfer || !this.model) {
            return;
        }
        const internal = this.isInternalDrag(event);
        const external = Array.from(event.dataTransfer.types).includes('Files');
        if (!internal && !external) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = internal && !event.altKey ? 'move' : 'copy';
        const target = this.dropFolderAt(event);
        const targetIndex = target ? this.rowIndex.get(target) : undefined;
        this.setDropTarget(targetIndex !== undefined ? this.rows[targetIndex].node.path : undefined, !target);
    }

    /** Highlights the folder row a drop goes to, or the whole tree for the root. */
    protected setDropTarget(path: string | undefined, root = false): void {
        this.scroller.classList.toggle('forge-tree-drop-root', root);
        if (this.dropTargetPath !== path) {
            this.dropTargetPath = path;
            this.view.render();
        }
    }

    protected onDrop(event: DragEvent): void {
        const dataTransfer = event.dataTransfer;
        if (!dataTransfer || !this.rootUri) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const target = this.dropFolderAt(event);
        this.setDropTarget(undefined);
        const targetUri = this.uriOf(target);
        if (!targetUri) {
            return;
        }
        const raw = dataTransfer.getData(TREE_DRAG_MIME);
        if (raw) {
            const paths = (JSON.parse(raw) as unknown[]).filter((path): path is string => typeof path === 'string');
            this.moveInto(paths, target, targetUri, event.altKey).catch(error => this.messages.error(String(error)));
            return;
        }
        const files = Array.from(dataTransfer.files);
        if (files.length > 0) {
            this.copyFromOs(files, targetUri).catch(error => this.messages.error(String(error)));
        }
    }

    protected async moveInto(paths: string[], target: string, targetUri: URI, copy: boolean): Promise<void> {
        for (const path of paths) {
            // Not into itself, its own subtree or the folder it already is in.
            if (isEqualOrDescendant(target, path) || parentPath(path) === target) {
                continue;
            }
            const source = this.uriOf(path);
            if (!source) {
                continue;
            }
            const destination = targetUri.resolve(source.path.base);
            if (copy) {
                await this.fileService.copy(source, destination);
            } else {
                await this.fileService.move(source, destination);
            }
        }
    }

    protected async copyFromOs(files: File[], targetUri: URI): Promise<void> {
        const api = electronFileApi();
        if (!api) {
            this.messages.warn('Dropping files from the system is supported in the desktop app only.');
            return;
        }
        for (const file of files) {
            const fsPath = api.getPathForFile(file);
            if (!fsPath) {
                continue;
            }
            const source = FileUri.create(fsPath);
            if (source.isEqualOrParent(targetUri)) {
                continue;
            }
            await this.fileService.copy(source, targetUri.resolve(source.path.base));
        }
    }

    // ---------------------------------------------------------------- lumino

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.view.measureRowHeight();
        this.view.render();
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.view.render();
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.scheduleRender();
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.scroller.focus();
        if (this.focusPath === undefined && this.rows.length > 0) {
            this.focusPath = this.rows[0].node.path;
            this.view.render();
        }
    }

    /** Number of row elements in the DOM (for tests: stays bounded however big the tree is). */
    get renderedRowCount(): number {
        return this.view.renderedCount;
    }
}
