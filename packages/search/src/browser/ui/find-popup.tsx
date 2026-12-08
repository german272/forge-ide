import * as React from '@theia/core/shared/react';
import { flushSync } from '@theia/core/shared/react-dom';
import { createRoot, Root } from '@theia/core/shared/react-dom/client';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeMeasure, ForgeMeasureName } from '@forge/core';
import { FILE_MASK_PRESETS } from '../../common/file-mask.js';
import { FindQuery, NAMED_SCOPES, NamedScope, parseStoredQuery, ScopeKind } from '../../common/find-query.js';
import { clampBounds, defaultPopupBounds, parseBounds, PopupBounds } from '../../common/popup-geometry.js';
import { QueryHistory } from '../../common/query-history.js';
import { FileMatches, SearchDone } from '../../common/search-protocol.js';
import { counterText, moveSelection, POPUP_RESULT_LIMIT, ResultRow, ResultSet, rowText } from '../../common/search-results.js';
import { buildSearchRegExp } from '../../common/text-search.js';
import { baseName, relativePath } from '../../common/uri-paths.js';
import type { FindPopupMode, OpenPopupOptions } from '../find-ui-api.js';
import { FindServices } from './find-services.js';
import { FindWindow } from './find-window.js';
import { PreviewEditor } from './preview-editor.js';
import { ReplaceService } from './replace-service.js';
import { RunHandle, SearchRunner } from './search-runner.js';
import { HighlightedText, themeRowHeight, VirtualList } from './virtual-list.js';

export const POPUP_ID = 'forge-find-popup';
const DEBOUNCE_MS = 80;
const PREVIEW_DELAY_MS = 30;
const STORAGE = {
    bounds: 'forge.find.popup.bounds',
    split: 'forge.find.popup.split',
    history: 'forge.find.history',
    options: 'forge.find.options'
};

type Flag = 'matchCase' | 'wholeWord' | 'regex';
type Dropdown = 'history' | 'masks' | 'menu' | undefined;
type ResizeEdge = 'e' | 's' | 'se';

/** Runs `callback` once the current frame has been painted. */
export function afterPaint(callback: () => void): void {
    requestAnimationFrame(() => setTimeout(callback, 0));
}

export function recordMeasure(name: ForgeMeasureName, start: number): void {
    try {
        performance.measure(name, { start, end: performance.now() });
    } catch (error) {
        console.warn(`Forge: could not record ${name}`, error);
    }
}

function readStorage(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

function writeStorage(key: string, value: string): void {
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // Storage full or disabled: the popup just forgets.
    }
}

interface PopupViewProps {
    readonly popup: FindPopup;
}

/**
 * WebStorm's Find in Files / Replace in Files popup. Floating over the editor, draggable and
 * resizable (bounds remembered), pin to keep it open on focus loss. Searches as you type (80 ms
 * debounce), lists the first 1000 matches in a virtualized list with an editable Monaco preview.
 *
 * The DOM stays mounted after the first opening (hidden with display: none), so reopening only
 * shows it and focuses the field.
 */
export class FindPopup {

    readonly rowHeight = themeRowHeight();

    protected host: HTMLDivElement | undefined;
    protected root: Root | undefined;
    protected visible = false;

    mode: FindPopupMode = 'find';
    query: FindQuery = parseStoredQuery(readStorage(STORAGE.options));
    replaceText = '';
    pinned = false;
    dropdown: Dropdown;
    historyIndex = -1;
    split: number;
    readonly history: QueryHistory = QueryHistory.parse(readStorage(STORAGE.history));

    results = new ResultSet(POPUP_RESULT_LIMIT);
    done: SearchDone | undefined;
    searching = false;
    selected = -1;
    regex: RegExp | undefined;
    regexError: string | undefined;
    busy = false;

    protected bounds: PopupBounds | undefined = parseBounds(readStorage(STORAGE.bounds));
    protected handle: RunHandle | undefined;
    protected generation = 0;
    protected debounceTimer: number | undefined;
    protected previewTimer: number | undefined;
    protected renderScheduled = false;
    protected preferredSelection = 0;
    protected preview: PreviewEditor | undefined;
    protected restoreFocus: HTMLElement | undefined;
    protected readonly iconCache = new Map<string, string>();
    input: HTMLInputElement | null = null;

    constructor(
        protected readonly services: FindServices,
        protected readonly runner: SearchRunner,
        protected readonly replaceService: ReplaceService,
        protected readonly findWindow: FindWindow
    ) {
        const storedSplit = Number(readStorage(STORAGE.split));
        this.split = storedSplit > 0.15 && storedSplit < 0.85 ? storedSplit : 0.45;
    }

    get isVisible(): boolean {
        return this.visible;
    }

    // ------------------------------------------------------------------ open / close

    async open(options: OpenPopupOptions): Promise<void> {
        const host = this.ensureHost();
        if (!this.visible) {
            const active = document.activeElement;
            this.restoreFocus = active instanceof HTMLElement && active !== document.body ? active : undefined;
        }
        this.mode = options.mode;
        this.dropdown = undefined;
        const selection = this.editorSelection();
        const text = selection ?? (this.query.text || this.history.latest || '');
        let query: FindQuery = { ...this.query, text };
        if (options.directory) {
            query = { ...query, scopeKind: 'directory', directory: this.displayDirectory(options.directory.toString()) };
        }
        this.query = query;
        this.applyBounds();
        host.style.display = '';
        if (!this.visible) {
            this.visible = true;
            window.addEventListener('keydown', this.onKeyDown, true);
            document.addEventListener('pointerdown', this.onPointerDown, true);
            window.addEventListener('resize', this.onWindowResize);
        }
        flushSync(() => this.renderView());
        this.input?.focus();
        this.input?.select();
        afterPaint(() => recordMeasure(ForgeMeasure.SearchPopupOpen, options.startedAt));
        if (text) {
            void this.runSearch();
        } else {
            this.clearResults();
        }
    }

    /** Hides the popup. Focus goes back where it was unless an editor is being opened. */
    close(restoreFocus = true): void {
        if (!this.visible || !this.host) {
            return;
        }
        this.visible = false;
        this.host.style.display = 'none';
        this.dropdown = undefined;
        window.removeEventListener('keydown', this.onKeyDown, true);
        document.removeEventListener('pointerdown', this.onPointerDown, true);
        window.removeEventListener('resize', this.onWindowResize);
        this.cancelSearch();
        this.preview?.clear();
        this.rememberQuery();
        writeStorage(STORAGE.options, JSON.stringify({ ...this.query, text: '' }));
        if (restoreFocus) {
            const target = this.restoreFocus;
            if (target && target.isConnected) {
                target.focus();
            } else {
                const editor = this.services.shell.currentWidget ?? this.services.shell.getWidgets('main')[0];
                if (editor) {
                    void this.services.shell.activateWidget(editor.id);
                }
            }
        }
        this.restoreFocus = undefined;
    }

    dispose(): void {
        this.close(false);
        this.preview?.dispose();
        this.root?.unmount();
        this.host?.remove();
    }

    // ------------------------------------------------------------------ query editing

    setText(text: string): void {
        this.query = { ...this.query, text };
        this.historyIndex = -1;
        this.renderView();
        this.scheduleSearch();
    }

    setReplace(text: string): void {
        this.replaceText = text;
        this.renderView();
    }

    toggleFlag(flag: Flag): void {
        this.query = { ...this.query, [flag]: !this.query[flag] };
        this.renderView();
        void this.runSearch();
    }

    updateQuery(change: Partial<FindQuery>, debounce = false): void {
        this.query = { ...this.query, ...change };
        this.renderView();
        if (debounce) {
            this.scheduleSearch();
        } else {
            void this.runSearch();
        }
    }

    setScopeKind(scopeKind: ScopeKind): void {
        if (scopeKind === 'directory' && !this.query.directory) {
            this.query = { ...this.query, directory: this.defaultDirectory() };
        }
        this.updateQuery({ scopeKind });
    }

    setNamedScope(namedScope: NamedScope): void {
        this.updateQuery({ namedScope });
    }

    togglePin(): void {
        this.pinned = !this.pinned;
        this.renderView();
    }

    toggleDropdown(dropdown: Exclude<Dropdown, undefined>): void {
        this.dropdown = this.dropdown === dropdown ? undefined : dropdown;
        this.historyIndex = this.dropdown === 'history' ? 0 : -1;
        this.renderView();
    }

    pickHistory(entry: string): void {
        this.dropdown = undefined;
        this.setText(entry);
        this.input?.focus();
    }

    pickMask(mask: string): void {
        this.dropdown = undefined;
        this.updateQuery({ mask, maskEnabled: true });
    }

    // ------------------------------------------------------------------ results

    select(index: number): void {
        if (index === this.selected || index < 0 || index >= this.results.rows.length) {
            return;
        }
        this.selected = index;
        this.renderView();
        this.schedulePreview();
    }

    /** Enter: opens the file at the match and closes the popup (stays open when pinned). */
    async openSelected(index = this.selected): Promise<void> {
        const row = this.results.rows[index];
        if (!row) {
            return;
        }
        this.history.add(this.query.text);
        writeStorage(STORAGE.history, JSON.stringify(this.history.items));
        if (!this.pinned) {
            this.close(false);
        }
        await this.openRow(row);
    }

    async openRow(row: ResultRow): Promise<void> {
        const line = row.match.line - 1;
        await this.services.editorManager.open(new URI(row.file.fileUri), {
            mode: 'activate',
            selection: { start: { line, character: row.match.column }, end: { line, character: row.match.column + row.match.length } }
        });
    }

    /** Ctrl/Cmd+Enter: moves the results to a tab of the Find tool window. */
    async openInFindWindow(): Promise<void> {
        if (!this.query.text || !this.regex) {
            return;
        }
        const complete = !!this.done && !this.done.truncated && !this.searching && !this.done.error;
        const files: FileMatches[] | undefined = complete ? [...this.results.files] : undefined;
        const query = this.query;
        const replace = this.mode === 'replace' ? this.replaceText : undefined;
        this.close(false);
        await this.findWindow.show({ query, replace, files });
    }

    async replaceSelected(): Promise<void> {
        const row = this.results.rows[this.selected];
        if (!row || !this.regex || this.busy) {
            return;
        }
        this.busy = true;
        try {
            const replaced = await this.replaceService.replaceOne(row.file.fileUri, row.match, this.regex, this.replaceText, this.query.regex);
            if (replaced) {
                this.preferredSelection = this.selected;
                await this.runSearch();
            }
        } finally {
            this.busy = false;
            this.renderView();
        }
    }

    /** Replace All: every match of the query (not only the listed 1000), confirmed when closed files change. */
    async replaceAll(): Promise<void> {
        const regex = this.regex;
        if (!regex || this.busy || !this.query.text) {
            return;
        }
        this.busy = true;
        this.renderView();
        try {
            const files = await this.collectAll();
            const occurrences = files.reduce((sum, file) => sum + file.matches.length, 0);
            if (files.length === 0) {
                this.services.messages.info('Nothing to replace');
                return;
            }
            const uris = files.map(file => file.fileUri);
            const closed = this.replaceService.closedFiles(uris);
            if (closed.length > 0) {
                const confirmed = await new ConfirmDialog({
                    title: 'Replace All',
                    msg: `Replace ${occurrences} ${occurrences === 1 ? 'occurrence' : 'occurrences'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}? `
                        + `${closed.length} of them ${closed.length === 1 ? 'is' : 'are'} not open in an editor and will be changed on disk.`,
                    ok: 'Replace',
                    cancel: 'Cancel'
                }).open();
                if (!confirmed) {
                    this.input?.focus();
                    return;
                }
            }
            const summary = await this.replaceService.replaceAll(uris, regex, this.replaceText, this.query.regex);
            this.history.add(this.query.text);
            this.close(true);
            void this.services.messages.info(`Replaced ${summary.occurrences} ${summary.occurrences === 1 ? 'occurrence' : 'occurrences'} `
                + `in ${summary.files} ${summary.files === 1 ? 'file' : 'files'}. Undo with ${navigator.platform.startsWith('Mac') ? '⌘Z' : 'Ctrl+Z'} in any of them.`,
            { timeout: 4000 });
        } finally {
            this.busy = false;
            this.renderView();
        }
    }

    /** All files with matches, without the popup limit. */
    protected collectAll(): Promise<FileMatches[]> {
        return new Promise(resolve => {
            const files: FileMatches[] = [];
            void this.runner.run(this.query, 'popup-replace-all', undefined, {
                onResults: batch => files.push(...batch),
                onDone: () => resolve(files)
            });
        });
    }

    // ------------------------------------------------------------------ searching

    protected scheduleSearch(): void {
        window.clearTimeout(this.debounceTimer);
        this.debounceTimer = window.setTimeout(() => void this.runSearch(), DEBOUNCE_MS);
    }

    protected cancelSearch(): void {
        window.clearTimeout(this.debounceTimer);
        this.generation++;
        this.handle?.cancel();
        this.handle = undefined;
    }

    protected clearResults(): void {
        this.cancelSearch();
        this.results = new ResultSet(POPUP_RESULT_LIMIT);
        this.done = undefined;
        this.searching = false;
        this.selected = -1;
        this.regexError = undefined;
        this.preview?.clear();
        this.renderNow();
    }

    async runSearch(): Promise<void> {
        const query = this.query;
        if (!query.text) {
            this.clearResults();
            return;
        }
        this.cancelSearch();
        const generation = this.generation;
        const built = buildSearchRegExp(query.text, query);
        this.regex = built instanceof RegExp ? built : undefined;
        this.regexError = typeof built === 'string' ? built : undefined;
        this.results = new ResultSet(POPUP_RESULT_LIMIT);
        this.done = undefined;
        this.selected = -1;
        this.searching = !this.regexError;
        const preferred = this.preferredSelection;
        this.preferredSelection = 0;
        if (this.regexError) {
            this.preview?.clear();
            this.renderNow();
            return;
        }
        this.scheduleRender();
        const startedAt = performance.now();
        const handle = await this.runner.run(query, 'popup', POPUP_RESULT_LIMIT + 1, {
            onResults: files => {
                if (generation !== this.generation) {
                    return;
                }
                const hadRows = this.results.rows.length > 0;
                this.results.add(files);
                const count = this.results.rows.length;
                if (this.selected < 0 && count > Math.min(preferred, POPUP_RESULT_LIMIT - 1)) {
                    this.selected = Math.min(preferred, count - 1);
                    this.schedulePreview();
                }
                if (!hadRows && count > 0) {
                    this.renderNow();
                    afterPaint(() => {
                        if (generation === this.generation && this.visible) {
                            recordMeasure(ForgeMeasure.SearchFirstResults, startedAt);
                        }
                    });
                } else {
                    this.scheduleRender();
                }
            },
            onDone: done => {
                if (generation !== this.generation) {
                    return;
                }
                this.done = done;
                this.searching = false;
                const count = this.results.rows.length;
                if (this.selected < 0 && count > 0) {
                    this.selected = Math.min(preferred, count - 1);
                    this.schedulePreview();
                } else if (count === 0) {
                    this.preview?.clear();
                }
                this.renderNow();
                afterPaint(() => {
                    // A search superseded or closed before its paint would report a stale time.
                    if (generation === this.generation && this.visible) {
                        recordMeasure(ForgeMeasure.SearchComplete, startedAt);
                    }
                });
            }
        });
        if (generation !== this.generation) {
            handle.cancel();
        } else {
            this.handle = handle;
        }
    }

    protected schedulePreview(): void {
        window.clearTimeout(this.previewTimer);
        this.previewTimer = window.setTimeout(() => {
            const row = this.results.rows[this.selected];
            if (row && this.preview && this.visible) {
                void this.preview.show(row.file.fileUri, row.match, this.regex);
            }
        }, PREVIEW_DELAY_MS);
    }

    // ------------------------------------------------------------------ rendering

    protected ensureHost(): HTMLDivElement {
        if (!this.host) {
            const host = document.createElement('div');
            host.id = POPUP_ID;
            host.className = 'forge-find-popup';
            host.setAttribute('role', 'dialog');
            host.style.display = 'none';
            document.body.appendChild(host);
            this.host = host;
            this.root = createRoot(host);
        }
        return this.host;
    }

    renderView(): void {
        this.root?.render(<FindPopupView popup={this} />);
    }

    protected renderNow(): void {
        flushSync(() => this.renderView());
    }

    protected scheduleRender(): void {
        if (!this.renderScheduled) {
            this.renderScheduled = true;
            requestAnimationFrame(() => {
                this.renderScheduled = false;
                if (this.visible) {
                    this.renderNow();
                }
            });
        }
    }

    setPreviewHost(node: HTMLDivElement | null): void {
        if (node && !this.preview) {
            this.preview = new PreviewEditor(this.services, node);
        }
    }

    counter(): string {
        if (this.regexError) {
            return this.regexError;
        }
        if (!this.query.text) {
            return '';
        }
        const truncated = !!this.done?.truncated || this.results.overLimit;
        const text = counterText(this.results.matchCount, this.results.fileCount, truncated);
        return this.searching && this.results.matchCount === 0 ? 'Searching…' : this.searching ? `${text}…` : text;
    }

    iconOf(fileUri: string): string {
        let icon = this.iconCache.get(fileUri);
        if (icon === undefined) {
            icon = this.services.labelProvider.getIcon(new URI(fileUri)) || 'file-icon';
            this.iconCache.set(fileUri, icon);
        }
        return icon;
    }

    // ------------------------------------------------------------------ geometry

    protected viewport(): { width: number; height: number } {
        return { width: window.innerWidth, height: window.innerHeight };
    }

    protected applyBounds(): void {
        const bounds = clampBounds(this.bounds ?? defaultPopupBounds(this.viewport()), this.viewport());
        this.bounds = bounds;
        if (this.host) {
            Object.assign(this.host.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px` });
        }
    }

    protected saveBounds(): void {
        if (this.bounds) {
            writeStorage(STORAGE.bounds, JSON.stringify(this.bounds));
        }
    }

    startDrag(event: React.PointerEvent): void {
        const target = event.target as HTMLElement;
        if (event.button !== 0 || target.closest('button, input, select, label, .forge-find-dropdown')) {
            return;
        }
        event.preventDefault();
        const start = this.bounds ?? defaultPopupBounds(this.viewport());
        this.track(event, (dx, dy) => ({ ...start, left: start.left + dx, top: start.top + dy }));
    }

    startResize(event: React.PointerEvent, edge: ResizeEdge): void {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const start = this.bounds ?? defaultPopupBounds(this.viewport());
        this.track(event, (dx, dy) => ({
            ...start,
            width: edge === 's' ? start.width : start.width + dx,
            height: edge === 'e' ? start.height : start.height + dy
        }));
    }

    startSplit(event: React.PointerEvent): void {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        const body = (event.currentTarget as HTMLElement).parentElement;
        if (!body) {
            return;
        }
        const rect = body.getBoundingClientRect();
        const move = (moveEvent: PointerEvent) => {
            this.split = Math.min(0.85, Math.max(0.15, (moveEvent.clientY - rect.top) / rect.height));
            this.renderView();
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            writeStorage(STORAGE.split, String(this.split));
            this.preview?.layout();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    }

    protected track(event: React.PointerEvent, next: (dx: number, dy: number) => PopupBounds): void {
        const x = event.clientX;
        const y = event.clientY;
        const move = (moveEvent: PointerEvent) => {
            this.bounds = clampBounds(next(moveEvent.clientX - x, moveEvent.clientY - y), this.viewport());
            this.applyBounds();
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            this.saveBounds();
            this.preview?.layout();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    }

    protected onWindowResize = (): void => this.applyBounds();

    // ------------------------------------------------------------------ keyboard and focus

    /**
     * Window capture listener: runs before Theia's keybinding dispatcher (document capture), so
     * Escape, Enter, arrows and Alt toggles typed in the popup never reach global keybindings.
     */
    protected onKeyDown = (event: KeyboardEvent): void => {
        const target = event.target as Node | null;
        if (!this.visible || !this.host || !target || !this.host.contains(target)) {
            return;
        }
        if (this.handleKey(event, !!(target as HTMLElement).closest?.('.forge-find-preview'))) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    protected handleKey(event: KeyboardEvent, inPreview: boolean): boolean {
        const ctrlOrCmd = navigator.platform.startsWith('Mac') ? event.metaKey : event.ctrlKey;
        if (event.key === 'Escape') {
            if (this.dropdown) {
                this.dropdown = undefined;
                this.renderView();
            } else {
                this.close(true);
            }
            return true;
        }
        if (event.key === 'Enter' && ctrlOrCmd && !event.altKey && !event.shiftKey) {
            void this.openInFindWindow();
            return true;
        }
        if (inPreview) {
            return false;
        }
        if (event.altKey && !event.ctrlKey && !event.metaKey) {
            const flag: Flag | undefined = event.code === 'KeyC' ? 'matchCase' : event.code === 'KeyO' ? 'wholeWord' : event.code === 'KeyX' ? 'regex' : undefined;
            if (flag) {
                this.toggleFlag(flag);
                return true;
            }
            if (event.key === 'ArrowDown') {
                if (this.dropdown !== 'history') {
                    this.toggleDropdown('history');
                }
                return true;
            }
        }
        if (event.ctrlKey || event.metaKey || event.altKey) {
            return false;
        }
        if (this.dropdown === 'history') {
            const items = this.history.items;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                this.historyIndex = moveSelection(this.historyIndex, event.key === 'ArrowDown' ? 1 : -1, items.length);
                this.renderView();
                return true;
            }
            if (event.key === 'Enter') {
                const entry = items[this.historyIndex];
                if (entry !== undefined) {
                    this.pickHistory(entry);
                }
                return true;
            }
        }
        const count = this.results.rows.length;
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp':
                this.select(moveSelection(this.selected, event.key === 'ArrowDown' ? 1 : -1, count));
                return true;
            case 'PageDown':
            case 'PageUp':
                this.select(moveSelection(this.selected, event.key === 'PageDown' ? 10 : -10, count));
                return true;
            case 'Enter': {
                const inReplace = (event.target as HTMLElement).classList.contains('forge-find-replace-input');
                if (inReplace && this.mode === 'replace') {
                    void this.replaceSelected();
                } else if (!(event.target instanceof HTMLButtonElement)) {
                    void this.openSelected();
                } else {
                    return false;
                }
                return true;
            }
        }
        return false;
    }

    /** Clicks outside close an unpinned popup (dialogs and Monaco overlays of the preview do not count). */
    protected onPointerDown = (event: PointerEvent): void => {
        const target = event.target as HTMLElement | null;
        if (!this.visible || this.pinned || this.busy || !target || this.host?.contains(target)) {
            return;
        }
        if (target.closest('.dialogOverlay, .context-view, .monaco-hover, .overflowingContentWidgets, .lm-Menu, .p-Menu, .theia-notification-list')) {
            return;
        }
        this.close(false);
    };

    // ------------------------------------------------------------------ helpers

    /** A single-line selection in the current editor becomes the query. */
    protected editorSelection(): string | undefined {
        const editor = MonacoEditor.get(this.services.editorManager.currentEditor);
        const control = editor?.getControl();
        const selection = control?.getSelection();
        const model = control?.getModel();
        if (!selection || !model || selection.isEmpty() || selection.startLineNumber !== selection.endLineNumber) {
            return undefined;
        }
        const text = model.getValueInRange(selection);
        return text.trim().length > 0 ? text : undefined;
    }

    protected defaultDirectory(): string {
        const uri = this.services.editorManager.currentEditor?.getResourceUri();
        return uri ? this.displayDirectory(uri.parent.toString()) : '';
    }

    /** Directory field text: relative to the first root when inside it, else the absolute path. */
    protected displayDirectory(folderUri: string): string {
        const roots = this.runner.rootUris();
        const root = roots[0];
        if (root && (folderUri === root || folderUri.startsWith(root.replace(/\/$/, '') + '/'))) {
            return folderUri === root ? '' : relativePath(root, folderUri);
        }
        return new URI(folderUri).path.fsPath();
    }

    protected rememberQuery(): void {
        if (this.query.text && this.results.matchCount > 0 && this.history.add(this.query.text)) {
            writeStorage(STORAGE.history, JSON.stringify(this.history.items));
        }
    }
}

// ====================================================================== view

function Toggle(props: { readonly on: boolean; readonly label: string; readonly title: string; readonly onClick: () => void; readonly className?: string }): React.ReactElement {
    return (
        <button
            type='button'
            className={`forge-find-toggle ${props.className ?? ''} ${props.on ? 'forge-find-toggle-on' : ''}`}
            title={props.title}
            aria-pressed={props.on}
            tabIndex={-1}
            onMouseDown={event => event.preventDefault()}
            onClick={props.onClick}>
            {props.label}
        </button>
    );
}

function FindPopupView({ popup }: PopupViewProps): React.ReactElement {
    const { query, mode, results } = popup;
    const rows = results.rows;
    const mac = navigator.platform.startsWith('Mac');
    const enterHint = mac ? '⌘↵' : 'Ctrl+Enter';
    const renderRow = (index: number): React.ReactNode => {
        const row = rows[index];
        const text = rowText(row.match);
        return (
            <div
                className={`forge-find-row ${index === popup.selected ? 'forge-find-row-selected' : ''}`}
                role='option'
                aria-selected={index === popup.selected}
                onMouseDown={event => {
                    event.preventDefault();
                    popup.select(index);
                }}
                onDoubleClick={() => void popup.openSelected(index)}>
                <HighlightedText text={text.text} start={text.highlightStart} end={text.highlightEnd} />
                <span className='forge-find-row-location'>
                    <span className={`forge-find-row-icon ${popup.iconOf(row.file.fileUri)}`} />
                    {baseName(row.file.fileUri)} <span className='forge-find-row-line'>{row.match.line}</span>
                </span>
            </div>
        );
    };
    return (
        <div className={`forge-find-popup-body forge-find-mode-${mode}`}>
            <div className='forge-find-header' onPointerDown={event => popup.startDrag(event)}>
                <span className='forge-find-title'>{mode === 'replace' ? 'Replace in Files' : 'Find in Files'}</span>
                <span className={`forge-find-counter ${popup.regexError ? 'forge-find-counter-error' : ''}`}>{popup.counter()}</span>
                <span className='forge-find-spacer' />
                <div className='forge-find-scopes' role='tablist'>
                    {(['project', 'directory', 'scope'] as const).map(kind => (
                        <button
                            key={kind}
                            type='button'
                            role='tab'
                            aria-selected={query.scopeKind === kind}
                            className={`forge-find-scope ${query.scopeKind === kind ? 'forge-find-scope-active' : ''}`}
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => popup.setScopeKind(kind)}>
                            {kind === 'project' ? 'In Project' : kind === 'directory' ? 'Directory' : 'Scope'}
                        </button>
                    ))}
                </div>
                <button type='button' className={`forge-find-icon-button ${popup.dropdown === 'menu' ? 'forge-find-toggle-on' : ''}`} title='Options'
                    onMouseDown={event => event.preventDefault()} onClick={() => popup.toggleDropdown('menu')}>
                    <span className='codicon codicon-filter' />
                </button>
                <button type='button' className={`forge-find-icon-button ${popup.pinned ? 'forge-find-toggle-on' : ''}`}
                    title={popup.pinned ? 'Unpin (close on focus loss)' : 'Pin (keep open on focus loss)'} aria-pressed={popup.pinned}
                    onMouseDown={event => event.preventDefault()} onClick={() => popup.togglePin()}>
                    <span className={`codicon ${popup.pinned ? 'codicon-pinned' : 'codicon-pin'}`} />
                </button>
                {popup.dropdown === 'menu' && (
                    <div className='forge-find-dropdown forge-find-menu'>
                        <label className='forge-find-dropdown-item'>
                            <input type='checkbox' checked={query.includeExcluded} onChange={() => popup.updateQuery({ includeExcluded: !query.includeExcluded })} />
                            Search in Excluded Files (.gitignore, search.exclude, node_modules, dist)
                        </label>
                    </div>
                )}
            </div>

            {query.scopeKind !== 'project' && (
                <div className='forge-find-scope-row'>
                    {query.scopeKind === 'directory' ? (
                        <>
                            <span className='forge-icon forge-icon-project' />
                            <input className='forge-find-directory' value={query.directory} placeholder='Project root' spellCheck={false}
                                onChange={event => popup.updateQuery({ directory: event.target.value }, true)} />
                            <label className='forge-find-check'>
                                <input type='checkbox' checked={query.recursive} onChange={() => popup.updateQuery({ recursive: !query.recursive })} />
                                Recursive
                            </label>
                        </>
                    ) : (
                        <select className='forge-find-named-scope' value={query.namedScope} onChange={event => popup.setNamedScope(event.target.value as NamedScope)}>
                            {NAMED_SCOPES.map(scope => <option key={scope.id} value={scope.id}>{scope.label}</option>)}
                        </select>
                    )}
                </div>
            )}

            <div className='forge-find-field'>
                <button type='button' className='forge-find-history-button' title='Recent searches (Alt+↓)' tabIndex={-1}
                    onMouseDown={event => event.preventDefault()} onClick={() => popup.toggleDropdown('history')}>
                    <span className='forge-icon forge-icon-search' />
                    <span className='forge-icon forge-icon-chevron-down forge-find-history-chevron' />
                </button>
                <input
                    ref={node => { popup.input = node; }}
                    className='forge-find-input'
                    value={query.text}
                    placeholder='Text to find'
                    spellCheck={false}
                    autoComplete='off'
                    aria-label='Text to find'
                    onChange={event => popup.setText(event.target.value)} />
                <Toggle on={query.matchCase} label='Cc' title='Match Case (Alt+C)' onClick={() => popup.toggleFlag('matchCase')} />
                <Toggle on={query.wholeWord} label='W' title='Words (Alt+O)' onClick={() => popup.toggleFlag('wholeWord')} />
                <Toggle on={query.regex} label='.*' title='Regex (Alt+X)' onClick={() => popup.toggleFlag('regex')} />
                {popup.dropdown === 'history' && (
                    <div className='forge-find-dropdown forge-find-history'>
                        {popup.history.items.length === 0 && <div className='forge-find-dropdown-empty'>No recent searches</div>}
                        {popup.history.items.map((entry, index) => (
                            <div key={entry} className={`forge-find-dropdown-item ${index === popup.historyIndex ? 'forge-find-dropdown-item-active' : ''}`}
                                onMouseDown={event => {
                                    event.preventDefault();
                                    popup.pickHistory(entry);
                                }}>
                                {entry}
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {mode === 'replace' && (
                <div className='forge-find-field'>
                    <span className='forge-find-field-label'>Replace</span>
                    <input
                        className='forge-find-replace-input'
                        value={popup.replaceText}
                        placeholder={query.regex ? 'Replacement ($1 for groups)' : 'Replacement'}
                        spellCheck={false}
                        autoComplete='off'
                        aria-label='Replacement'
                        onChange={event => popup.setReplace(event.target.value)} />
                </div>
            )}

            <div className='forge-find-mask-row'>
                <label className='forge-find-check'>
                    <input type='checkbox' checked={query.maskEnabled} onChange={() => popup.updateQuery({ maskEnabled: !query.maskEnabled })} />
                    File mask
                </label>
                <input className='forge-find-mask' value={query.mask} disabled={!query.maskEnabled} spellCheck={false}
                    onChange={event => popup.updateQuery({ mask: event.target.value }, true)} />
                <button type='button' className='forge-find-icon-button' title='Mask presets' tabIndex={-1}
                    onMouseDown={event => event.preventDefault()} onClick={() => popup.toggleDropdown('masks')}>
                    <span className='forge-icon forge-icon-chevron-down' />
                </button>
                {popup.dropdown === 'masks' && (
                    <div className='forge-find-dropdown forge-find-masks'>
                        {FILE_MASK_PRESETS.map(mask => (
                            <div key={mask} className='forge-find-dropdown-item' onMouseDown={event => {
                                event.preventDefault();
                                popup.pickMask(mask);
                            }}>{mask}</div>
                        ))}
                    </div>
                )}
            </div>

            <div className='forge-find-content'>
                <div className='forge-find-results' style={{ flexBasis: `${popup.split * 100}%` }}>
                    {rows.length > 0 ? (
                        <VirtualList count={rows.length} rowHeight={popup.rowHeight} renderRow={renderRow} scrollToIndex={popup.selected}
                            className='forge-find-list' ariaLabel='Search results' />
                    ) : (
                        <div className='forge-find-empty'>{query.text && !popup.searching && !popup.regexError ? 'Nothing found' : ''}</div>
                    )}
                </div>
                <div className='forge-find-splitter' onPointerDown={event => popup.startSplit(event)} />
                <div className='forge-find-preview' ref={node => popup.setPreviewHost(node)} />
            </div>

            <div className='forge-find-footer'>
                <span className='forge-find-hint'>↑↓ select · ↵ open · {enterHint} Open in Find Window · Esc close</span>
                <span className='forge-find-spacer' />
                {mode === 'replace' && (
                    <>
                        <button type='button' className='forge-find-button' disabled={popup.selected < 0 || popup.busy} onClick={() => void popup.replaceSelected()}>Replace</button>
                        <button type='button' className='forge-find-button forge-find-replace-all' disabled={!popup.regex || popup.busy || results.matchCount === 0}
                            onClick={() => void popup.replaceAll()}>Replace All</button>
                    </>
                )}
                <button type='button' className='forge-find-button forge-find-button-primary forge-find-open-window' disabled={!popup.regex}
                    title={`Open in Find Window (${enterHint})`} onClick={() => void popup.openInFindWindow()}>Open in Find Window</button>
            </div>

            <div className='forge-find-resize forge-find-resize-e' onPointerDown={event => popup.startResize(event, 'e')} />
            <div className='forge-find-resize forge-find-resize-s' onPointerDown={event => popup.startResize(event, 's')} />
            <div className='forge-find-resize forge-find-resize-se' onPointerDown={event => popup.startResize(event, 'se')} />
        </div>
    );
}
