import * as React from '@theia/core/shared/react';
import { ContextKey } from '@theia/core/lib/browser/context-key-service';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { Message } from '@theia/core/shared/@lumino/messaging';
import { Disposable } from '@theia/core/lib/common/disposable';
import { PreferenceScope } from '@theia/core/lib/common/preferences/preference-scope';
import URI from '@theia/core/lib/common/uri';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { ForgeGitCommands, ForgeGitContextKeys } from '@forge/core';
import {
    COMMIT_CHECK_TODO_PREFERENCE, COMMIT_OPTIMIZE_IMPORTS_PREFERENCE, COMMIT_REFORMAT_PREFERENCE, COMMIT_RUN_HOOKS_PREFERENCE
} from '../../common/git-preferences.js';
import { CommitActions } from './commit-actions.js';
import { CommitProgress, formatElapsed, shouldNotifyCommitEnd } from './commit-progress.js';
import { CommitProgressStrip } from './commit-progress-strip.js';
import type { CommitServices } from './commit-services.js';
import { buildCommitRows, CommitRow, CommitTreeFile, CommitTreeList, summaryText, UNVERSIONED_LIST_ID } from './commit-tree.js';
import { COMMIT_VIEW_CONTEXT_MENU, COMMIT_VIEW_ID, CommitView, CommitViewContextKeys } from './commit-view-api.js';
import { CommitVirtualList } from './commit-virtual-list.js';
import { HunkCounter } from './hunk-counter.js';

const GROUP_BY_DIRECTORY_KEY = 'forge.git.commit.groupByDirectory';
const DRAG_MIME = 'application/x-forge-commit-files';

interface CommitOption {
    readonly preference: string;
    readonly label: string;
    readonly fallback: boolean;
}

const COMMIT_OPTIONS: readonly CommitOption[] = [
    { preference: COMMIT_RUN_HOOKS_PREFERENCE, label: 'Run Git hooks', fallback: true },
    { preference: COMMIT_CHECK_TODO_PREFERENCE, label: 'Check TODO', fallback: false },
    { preference: COMMIT_REFORMAT_PREFERENCE, label: 'Reformat code', fallback: false },
    { preference: COMMIT_OPTIMIZE_IMPORTS_PREFERENCE, label: 'Optimize imports', fallback: false }
];

/** Row height from the theme token (24px, 20px in compact mode). */
function themeRowHeight(): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue('--forge-row-height'));
    return Number.isFinite(value) && value > 0 ? value : 24;
}

function isMac(): boolean {
    return navigator.platform.toUpperCase().includes('MAC');
}

/** Ctrl on other systems, Cmd on macOS (and Ctrl there too, as WebStorm accepts both in the message field). */
function isCtrlCmd(event: React.KeyboardEvent | React.MouseEvent): boolean {
    return isMac() ? event.metaKey || event.ctrlKey : event.ctrlKey;
}

/**
 * The Commit tool window (left, Alt+0): a virtualized tree of changelists → folders → files with tri-state
 * checkboxes, the message field with Amend and history, commit options and the Commit buttons.
 */
export class CommitWidget extends ReactWidget implements CommitView {

    protected rows: CommitRow[] = [];
    protected rowsDirty = true;
    protected readonly rowIndex = new Map<string, number>();
    protected readonly selected = new Set<string>();
    protected focusedId: string | undefined;
    protected anchorId: string | undefined;
    protected readonly collapsed = new Set<string>();
    protected groupByDirectory = false;
    protected amend = false;
    /** The HEAD message Amend put into the empty field (cleared again when Amend is unticked). */
    protected amendFilled: string | undefined;
    protected busy = false;
    /** The running commit (strip above the message); undefined when idle. */
    protected progress: CommitProgress | undefined;
    protected optionsOpen = false;
    protected dropTargetId: string | undefined;
    protected revealIndex: number | undefined;
    protected pendingFocus: 'message' | 'tree' | undefined;
    protected updateWhenShown = true;
    protected listElement: HTMLDivElement | null = null;
    protected messageElement: HTMLTextAreaElement | null = null;
    protected readonly rowHeight = themeRowHeight();
    protected readonly iconCache = new Map<string, string>();
    protected readonly hunks: HunkCounter;
    protected readonly messageFocusKey: ContextKey<boolean>;
    protected scopedTree: Disposable | undefined;
    protected scopedMessage: Disposable | undefined;
    protected readonly closeOptions = (event: MouseEvent) => {
        if (event.target instanceof Element && event.target.closest('.forge-commit-options, .forge-commit-options-button')) {
            return;
        }
        this.setOptionsOpen(false);
    };

    constructor(protected readonly services: CommitServices, protected readonly actions: CommitActions, monacoWorkspace: MonacoWorkspace) {
        super();
        this.id = COMMIT_VIEW_ID;
        this.title.label = 'Commit';
        this.title.caption = 'Commit';
        this.title.iconClass = 'forge-icon forge-icon-commit';
        this.title.closable = false;
        this.addClass('forge-commit-view');
        this.node.tabIndex = -1;
        this.messageFocusKey = services.contextKeys.createKey<boolean>(ForgeGitContextKeys.COMMIT_MESSAGE_FOCUS, false);
        this.hunks = new HunkCounter(() => services.repositories.server, () => this.update());

        const invalidate = () => {
            this.rowsDirty = true;
            this.update();
        };
        this.toDispose.pushAll([
            services.changelists.onDidChange(invalidate),
            services.selection.onDidChange(invalidate),
            services.repositories.onDidChangeRepositories(invalidate),
            ...(services.operationBanner ? [services.operationBanner.onDidChange(() => this.update())] : []),
            monacoWorkspace.onDidSaveTextDocument(model => {
                const uri = new URI(model.uri);
                if (uri.scheme === 'file') {
                    this.hunks.invalidateFile(uri.path.fsPath());
                    this.update();
                }
            }),
            services.labels.onDidChange(() => {
                this.iconCache.clear();
                this.update();
            }),
            services.preferences.onPreferenceChanged(change => {
                if (COMMIT_OPTIONS.some(option => option.preference === change.preferenceName)) {
                    this.update();
                }
            }),
            Disposable.create(() => {
                this.hunks.dispose();
                this.scopedTree?.dispose();
                this.scopedMessage?.dispose();
                this.messageFocusKey.set(false);
                document.removeEventListener('mousedown', this.closeOptions, true);
            })
        ]);
        services.storage.getData<boolean>(GROUP_BY_DIRECTORY_KEY, false).then(value => {
            if (value !== this.groupByDirectory) {
                this.groupByDirectory = value;
                invalidate();
            }
        }).catch(() => undefined);
        services.changelists.load().then(invalidate, invalidate);
        this.update();
    }

    // ------------------------------------------------------------------ CommitView

    focusMessage(): void {
        if (this.messageElement) {
            this.messageElement.focus();
        } else {
            this.pendingFocus = 'message';
        }
    }

    hasIncludedChanges(): boolean {
        return this.actions.includedFiles().length > 0;
    }

    async commit(push: boolean): Promise<void> {
        if (this.busy) {
            return;
        }
        this.busy = true;
        const progress = new CommitProgress();
        this.progress = progress;
        const stopListening = progress.onChange(() => {
            if (progress.finished) {
                stopListening();
                this.notifyCommitEnd(progress);
            }
        });
        this.update();
        try {
            const ok = await this.actions.commit({ message: this.messageElement?.value ?? '', amend: this.amend, push }, progress);
            if (ok) {
                // The message stays in the field as a starting point for the next commit; selected while
                // the field has the focus, so typing replaces it at once.
                const field = this.messageElement;
                if (field && document.activeElement === field) {
                    field.select();
                }
                this.amend = false;
                this.amendFilled = undefined;
            }
        } finally {
            stopListening();
            this.progress = undefined;
            this.busy = false;
            this.update();
        }
    }

    /** Long checks while the user is elsewhere: an OS notification when the commit is done or failed. */
    protected notifyCommitEnd(progress: CommitProgress): void {
        if (typeof Notification === 'undefined' || !shouldNotifyCommitEnd(progress.outcome, progress.elapsedMs, document.hasFocus())) {
            return;
        }
        const committed = progress.outcome === 'committed';
        try {
            const notification = new Notification(committed ? 'Commit finished' : 'Commit failed', {
                body: committed
                    ? `Checks and commit took ${formatElapsed(progress.elapsedMs)}.`
                    : 'A check or git hook rejected the commit. Open Forge to see the output.',
                tag: 'forge-commit'
            });
            notification.onclick = () => {
                window.focus();
                notification.close();
            };
        } catch (error) {
            console.warn('Forge git: could not show an OS notification', error);
        }
    }

    // ------------------------------------------------------------------ selection API (commands)

    protected filesByPath(): Map<string, CommitTreeFile> {
        return new Map(this.services.changelists.files.map(file => [file.path, file]));
    }

    /** Files of the selected rows (groups contribute their files), in tree order. */
    selectedFiles(): CommitTreeFile[] {
        this.ensureRows();
        const byPath = this.filesByPath();
        const result: CommitTreeFile[] = [];
        const seen = new Set<string>();
        for (const row of this.rows) {
            if (!this.selected.has(row.id)) {
                continue;
            }
            for (const path of row.files) {
                const file = byPath.get(path);
                if (file && !seen.has(path)) {
                    seen.add(path);
                    result.push(file);
                }
            }
        }
        return result;
    }

    /** The file of the focused row, else of the first selected file row. */
    currentFile(): CommitTreeFile | undefined {
        this.ensureRows();
        const focused = this.focusedId !== undefined ? this.rows[this.rowIndex.get(this.focusedId) ?? -1] : undefined;
        if (focused?.file && this.selected.has(focused.id)) {
            return focused.file;
        }
        return this.rows.find(row => row.file && this.selected.has(row.id))?.file;
    }

    /** The changelist of the single selected changelist row. */
    selectedChangelistId(): string | undefined {
        this.ensureRows();
        const lists = this.rows.filter(row => row.type === 'changelist' && this.selected.has(row.id));
        return lists.length === 1 ? lists[0].listId : undefined;
    }

    showDiff(): void {
        const file = this.currentFile();
        if (file) {
            this.actions.openDiff(file, false).catch(error => console.error('Forge git: could not open the diff', error));
        }
    }

    jumpToSource(): void {
        const file = this.currentFile();
        if (file) {
            this.actions.openSource(file).catch(error => console.error('Forge git: could not open the file', error));
        }
    }

    rollbackSelected(): void {
        this.actions.rollback(this.selectedFiles()).catch(error => console.error('Forge git: rollback failed', error));
    }

    newChangelist(): void {
        this.actions.newChangelist().catch(error => console.error('Forge git: could not create a changelist', error));
    }

    refresh(): void {
        this.services.repositories.refreshAll().catch(error => console.error('Forge git: refresh failed', error));
    }

    expandAll(): void {
        this.collapsed.clear();
        this.rowsDirty = true;
        this.update();
    }

    collapseAll(): void {
        this.collapsed.clear();
        this.rowsDirty = true;
        this.ensureRows();
        for (const row of this.rows) {
            if (row.expandable) {
                this.collapsed.add(row.id);
            }
        }
        this.rowsDirty = true;
        // Focus moves to the top-level group that contained the focused row.
        const focused = this.focusedId !== undefined ? this.rows[this.rowIndex.get(this.focusedId) ?? -1] : undefined;
        this.focusedId = this.rows.find(row => row.depth === 0 && (!focused || row.listId === focused.listId))?.id;
        this.selected.clear();
        if (this.focusedId) {
            this.selected.add(this.focusedId);
        }
        this.update();
    }

    toggleGroupByDirectory(): void {
        this.groupByDirectory = !this.groupByDirectory;
        this.services.storage.setData(GROUP_BY_DIRECTORY_KEY, this.groupByDirectory).catch(() => undefined);
        this.rowsDirty = true;
        this.update();
    }

    // ------------------------------------------------------------------ lifecycle

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        if (this.pendingFocus === 'message' && this.messageElement) {
            this.messageElement.focus();
            this.pendingFocus = undefined;
        } else if (this.listElement && !this.node.contains(document.activeElement)) {
            this.listElement.focus();
        } else if (!this.listElement) {
            this.pendingFocus = this.pendingFocus ?? 'tree';
            this.node.focus();
        }
    }

    /** Hidden: skip rendering (status events keep coming); render once when shown again. */
    protected override onUpdateRequest(msg: Message): void {
        if (!this.isVisible) {
            this.updateWhenShown = true;
            return;
        }
        this.updateWhenShown = false;
        super.onUpdateRequest(msg);
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        if (this.updateWhenShown) {
            this.update();
        }
    }

    protected override onBeforeDetach(msg: Message): void {
        this.setOptionsOpen(false);
        super.onBeforeDetach(msg);
    }

    protected ensureRows(): void {
        if (!this.rowsDirty) {
            return;
        }
        this.rowsDirty = false;
        const { changelists, selection, repositories } = this.services;
        const data = changelists.data;
        const lists: CommitTreeList[] = data.lists.map(list => ({ id: list.id, name: list.name, active: list.id === data.activeId }));
        this.rows = buildCommitRows(lists, changelists.files, {
            groupByDirectory: this.groupByDirectory,
            collapsed: this.collapsed,
            inclusion: path => selection.inclusion(path),
            projectRoot: repositories.projectRoot
        });
        this.rowIndex.clear();
        this.rows.forEach((row, index) => this.rowIndex.set(row.id, index));
        for (const id of Array.from(this.selected)) {
            if (!this.rowIndex.has(id)) {
                this.selected.delete(id);
            }
        }
        if (this.focusedId !== undefined && !this.rowIndex.has(this.focusedId)) {
            this.focusedId = undefined;
        }
    }

    // ------------------------------------------------------------------ tree interaction

    protected rowAt(target: EventTarget | null): CommitRow | undefined {
        if (!(target instanceof Element)) {
            return undefined;
        }
        const element = target.closest<HTMLElement>('.forge-commit-row');
        const id = element?.dataset.rowId;
        const index = id !== undefined ? this.rowIndex.get(id) : undefined;
        return index !== undefined ? this.rows[index] : undefined;
    }

    protected focusRow(id: string | undefined, mode: 'replace' | 'extend' | 'toggle' | 'keep' = 'replace'): void {
        if (id === undefined) {
            return;
        }
        if (mode === 'replace') {
            this.selected.clear();
            this.selected.add(id);
            this.anchorId = id;
        } else if (mode === 'toggle') {
            if (this.selected.has(id)) {
                this.selected.delete(id);
            } else {
                this.selected.add(id);
            }
            this.anchorId = id;
        } else if (mode === 'extend') {
            const from = this.rowIndex.get(this.anchorId ?? id) ?? 0;
            const to = this.rowIndex.get(id) ?? 0;
            this.selected.clear();
            for (let index = Math.min(from, to); index <= Math.max(from, to); index++) {
                this.selected.add(this.rows[index].id);
            }
        }
        this.focusedId = id;
        this.revealIndex = this.rowIndex.get(id);
        this.update();
    }

    protected toggleExpanded(row: CommitRow, expanded = !row.expanded): void {
        if (!row.expandable || expanded === row.expanded) {
            return;
        }
        if (expanded) {
            this.collapsed.delete(row.id);
        } else {
            this.collapsed.add(row.id);
        }
        this.rowsDirty = true;
        this.update();
    }

    protected toggleCheck(rows: readonly CommitRow[]): void {
        const files = Array.from(new Set(rows.flatMap(row => row.files)));
        if (files.length === 0) {
            return;
        }
        const allIncluded = files.every(file => this.services.selection.inclusion(file) === 'all');
        this.services.selection.setIncludedAll(files, !allIncluded);
    }

    protected onRowMouseDown = (event: React.MouseEvent<HTMLDivElement>): void => {
        const row = this.rowAt(event.target);
        if (!row || event.button !== 0) {
            return;
        }
        const target = event.target as Element;
        if (target.closest('.forge-commit-twistie')) {
            this.toggleExpanded(row);
            this.focusRow(row.id);
            event.preventDefault();
            return;
        }
        if (target.closest('.forge-commit-checkbox')) {
            this.toggleCheck([row]);
            if (!this.selected.has(row.id)) {
                this.focusRow(row.id);
            }
            event.preventDefault();
            this.listElement?.focus();
            return;
        }
        if (event.shiftKey) {
            this.focusRow(row.id, 'extend');
        } else if (isCtrlCmd(event)) {
            this.focusRow(row.id, 'toggle');
        } else if (!this.selected.has(row.id) || this.selected.size === 1) {
            this.focusRow(row.id);
        } else {
            // Keep a multi-selection for dragging; a plain click without drag selects the row on mouseup.
            this.focusedId = row.id;
        }
    };

    protected onRowClick = (event: React.MouseEvent<HTMLDivElement>): void => {
        const row = this.rowAt(event.target);
        if (row && event.button === 0 && !event.shiftKey && !isCtrlCmd(event) && this.selected.size > 1
            && !(event.target as Element).closest('.forge-commit-checkbox, .forge-commit-twistie')) {
            this.focusRow(row.id);
        }
    };

    protected onRowDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
        const row = this.rowAt(event.target);
        if (!row || (event.target as Element).closest('.forge-commit-checkbox, .forge-commit-twistie')) {
            return;
        }
        if (row.file) {
            this.actions.openDiff(row.file, false).catch(error => console.error('Forge git: could not open the diff', error));
        } else {
            this.toggleExpanded(row);
        }
    };

    protected onContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
        event.preventDefault();
        event.stopPropagation();
        const row = this.rowAt(event.target);
        if (row && !this.selected.has(row.id)) {
            this.focusRow(row.id);
        }
        this.services.contextMenu.render({
            menuPath: COMMIT_VIEW_CONTEXT_MENU,
            anchor: { x: event.clientX, y: event.clientY },
            context: this.listElement ?? this.node,
            onHide: () => this.listElement?.focus()
        });
    };

    protected onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        this.ensureRows();
        const index = this.focusedId !== undefined ? this.rowIndex.get(this.focusedId) ?? -1 : -1;
        const current = index >= 0 ? this.rows[index] : undefined;
        const move = (to: number) => {
            if (this.rows.length === 0) {
                return;
            }
            const clamped = Math.max(0, Math.min(this.rows.length - 1, to));
            this.focusRow(this.rows[clamped].id, event.shiftKey ? 'extend' : 'replace');
        };
        const page = Math.max(1, Math.floor((this.listElement?.clientHeight ?? 0) / this.rowHeight) - 1);
        let handled = true;
        switch (event.key) {
            case 'ArrowDown':
                move(index + 1);
                break;
            case 'ArrowUp':
                move(index < 0 ? 0 : index - 1);
                break;
            case 'PageDown':
                move(index + page);
                break;
            case 'PageUp':
                move(index - page);
                break;
            case 'Home':
                move(0);
                break;
            case 'End':
                move(this.rows.length - 1);
                break;
            case 'ArrowRight':
                if (current?.expandable && !current.expanded) {
                    this.toggleExpanded(current, true);
                } else if (current?.expandable) {
                    move(index + 1);
                }
                break;
            case 'ArrowLeft':
                if (current?.expandable && current.expanded) {
                    this.toggleExpanded(current, false);
                } else if (current) {
                    for (let parent = index - 1; parent >= 0; parent--) {
                        if (this.rows[parent].depth < current.depth) {
                            this.focusRow(this.rows[parent].id);
                            break;
                        }
                    }
                }
                break;
            case ' ': {
                const rows = this.rows.filter(row => this.selected.has(row.id));
                this.toggleCheck(rows.length > 0 ? rows : current ? [current] : []);
                break;
            }
            case 'Enter':
                if (current?.file) {
                    this.actions.openSource(current.file).catch(error => console.error('Forge git: could not open the file', error));
                } else if (current) {
                    this.toggleExpanded(current);
                }
                break;
            case 'F4':
                this.jumpToSource();
                break;
            default:
                if (isCtrlCmd(event) && !event.altKey && event.code === 'KeyD') {
                    this.showDiff();
                } else if (isCtrlCmd(event) && !event.altKey && event.code === 'KeyA') {
                    this.selected.clear();
                    this.rows.forEach(row => this.selected.add(row.id));
                    this.update();
                } else {
                    handled = false;
                }
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    // ------------------------------------------------------------------ drag and drop

    protected onDragStart = (event: React.DragEvent<HTMLDivElement>): void => {
        const row = this.rowAt(event.target);
        if (!row || row.listId === UNVERSIONED_LIST_ID || (row.type !== 'file' && row.type !== 'folder')) {
            event.preventDefault();
            return;
        }
        const files = this.selected.has(row.id)
            ? this.selectedFiles().filter(file => file.listId !== UNVERSIONED_LIST_ID).map(file => file.path)
            : [...row.files];
        if (files.length === 0) {
            event.preventDefault();
            return;
        }
        event.dataTransfer.setData(DRAG_MIME, JSON.stringify(files));
        event.dataTransfer.setData('text/plain', files.join('\n'));
        event.dataTransfer.effectAllowed = 'move';
    };

    protected dropListOf(event: React.DragEvent): string | undefined {
        if (!event.dataTransfer.types.includes(DRAG_MIME)) {
            return undefined;
        }
        const row = this.rowAt(event.target);
        return row && row.listId !== UNVERSIONED_LIST_ID ? row.listId : undefined;
    }

    protected onDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
        const listId = this.dropListOf(event);
        const targetId = listId !== undefined ? `list:${listId}` : undefined;
        if (listId !== undefined) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
        }
        if (targetId !== this.dropTargetId) {
            this.dropTargetId = targetId;
            this.update();
        }
    };

    protected onDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            this.dropTargetId = undefined;
            this.update();
        }
    };

    protected onDrop = (event: React.DragEvent<HTMLDivElement>): void => {
        const listId = this.dropListOf(event);
        this.dropTargetId = undefined;
        this.update();
        if (listId === undefined) {
            return;
        }
        event.preventDefault();
        try {
            const parsed: unknown = JSON.parse(event.dataTransfer.getData(DRAG_MIME));
            if (Array.isArray(parsed)) {
                const files = parsed.filter((item): item is string => typeof item === 'string');
                this.services.changelists.move(files, listId);
            }
        } catch (error) {
            console.warn('Forge git: invalid drop data', error);
        }
    };

    // ------------------------------------------------------------------ message field

    protected setListElement = (element: HTMLDivElement | null): void => {
        if (element === this.listElement) {
            return;
        }
        this.listElement = element;
        this.scopedTree?.dispose();
        this.scopedTree = undefined;
        if (element) {
            const scoped = this.services.contextKeys.createScoped(element);
            scoped.setContext(CommitViewContextKeys.TREE_FOCUS, true);
            this.scopedTree = scoped;
            if (this.pendingFocus === 'tree') {
                this.pendingFocus = undefined;
                element.focus();
            }
        }
    };

    protected setMessageElement = (element: HTMLTextAreaElement | null): void => {
        if (element === this.messageElement) {
            return;
        }
        this.messageElement = element;
        this.scopedMessage?.dispose();
        this.scopedMessage = undefined;
        if (element) {
            const scoped = this.services.contextKeys.createScoped(element);
            scoped.setContext(ForgeGitContextKeys.COMMIT_MESSAGE_FOCUS, true);
            this.scopedMessage = scoped;
            if (this.pendingFocus === 'message') {
                this.pendingFocus = undefined;
                element.focus();
            }
        }
    };

    protected onMessageKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            this.commit(false).catch(error => console.error('Forge git: commit failed', error));
        } else if (event.code === 'KeyM' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            this.showMessageHistory().catch(error => console.error('Forge git: could not show the message history', error));
        }
    };

    async showMessageHistory(): Promise<void> {
        const history = this.services.changelists.data.messageHistory;
        if (history.length === 0) {
            this.services.messages.info('No commit messages yet.');
            return;
        }
        const picked = await this.services.quickInput.showQuickPick(history.map(message => {
            const [subject, ...rest] = message.split('\n');
            return { label: subject, detail: rest.join(' ').trim() || undefined, message };
        }), { placeholder: 'Commit message history' });
        if (picked && this.messageElement) {
            this.messageElement.value = picked.message;
            this.messageElement.focus();
        }
    }

    protected onAmendChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
        this.amend = event.currentTarget.checked;
        this.update();
        const field = this.messageElement;
        if (!field) {
            return;
        }
        if (this.amend && !field.value.trim()) {
            const repo = this.actions.includedFiles()[0]?.repo ?? this.services.repositories.primary?.root;
            if (!repo) {
                return;
            }
            this.actions.headMessage(repo).then(message => {
                if (message && this.amend && !field.value.trim()) {
                    field.value = message.trim();
                    this.amendFilled = field.value;
                }
            }).catch(error => console.warn('Forge git: could not read the HEAD message', error));
        } else if (!this.amend && this.amendFilled !== undefined && field.value === this.amendFilled) {
            field.value = '';
            this.amendFilled = undefined;
        }
    };

    protected setOptionsOpen(open: boolean): void {
        if (open === this.optionsOpen) {
            return;
        }
        this.optionsOpen = open;
        if (open) {
            document.addEventListener('mousedown', this.closeOptions, true);
        } else {
            document.removeEventListener('mousedown', this.closeOptions, true);
        }
        this.update();
    }

    protected optionValue(option: CommitOption): boolean {
        const value = this.services.preferences.get<boolean>(option.preference, option.fallback);
        return typeof value === 'boolean' ? value : option.fallback;
    }

    protected setOption(option: CommitOption, value: boolean): void {
        // User scope: remembered between commits and projects, never written into the project folder.
        this.services.preferences.set(option.preference, value, PreferenceScope.User)
            .catch(error => console.error('Forge git: could not save the commit option', error));
    }

    // ------------------------------------------------------------------ render

    protected iconOf(row: CommitRow): string {
        if (row.type === 'folder') {
            return 'codicon codicon-folder';
        }
        if (row.type === 'repo') {
            return 'codicon codicon-repo';
        }
        if (!row.file) {
            return '';
        }
        let icon = this.iconCache.get(row.file.path);
        if (icon === undefined) {
            icon = this.services.labels.getIcon(URI.fromFilePath(row.file.path)) || 'codicon codicon-file';
            this.iconCache.set(row.file.path, icon);
        }
        return icon;
    }

    protected renderRow = (index: number): React.ReactNode => {
        const row = this.rows[index];
        if (!row) {
            return undefined;
        }
        const classes = ['forge-commit-row', `forge-commit-row-${row.type}`];
        if (this.selected.has(row.id)) {
            classes.push('forge-commit-selected');
        }
        if (row.id === this.focusedId) {
            classes.push('forge-commit-focused');
        }
        if (row.id === this.dropTargetId) {
            classes.push('forge-commit-drop-target');
        }
        if (row.file) {
            classes.push(`forge-commit-kind-${row.file.kind}`);
        }
        if (row.active) {
            classes.push('forge-commit-active-list');
        }
        const isGroup = row.type === 'changelist' || row.type === 'unversioned';
        const icon = this.iconOf(row);
        return (
            <div
                className={classes.join(' ')}
                data-row-id={row.id}
                data-path={row.file?.path}
                data-changelist={isGroup ? row.listId : undefined}
                data-kind={row.file?.kind ?? row.type}
                role='treeitem'
                aria-level={row.depth + 1}
                aria-selected={this.selected.has(row.id)}
                aria-expanded={row.expandable ? row.expanded : undefined}
                draggable={row.type === 'file' || row.type === 'folder'}
                title={row.file ? this.actions.displayPath(row.file) : row.label}
                style={{ '--forge-commit-depth': row.depth } as React.CSSProperties}>
                <span className={`forge-commit-twistie codicon ${row.expandable ? (row.expanded ? 'codicon-chevron-down' : 'codicon-chevron-right') : 'forge-commit-twistie-none'}`} />
                <span className='forge-commit-checkbox' role='checkbox' aria-checked={row.check} aria-label={`Include ${row.label}`} />
                {icon ? <span className={`forge-commit-icon ${icon}`} /> : undefined}
                <span className='forge-commit-label'>{row.label}</span>
                {row.description ? <span className='forge-commit-description'>{row.description}</span> : undefined}
            </div>
        );
    };

    protected renderToolbar(): React.ReactNode {
        const hasFiles = this.selectedFiles().some(file => file.listId !== UNVERSIONED_LIST_ID);
        const button = (icon: string, title: string, onClick: () => void, options: { enabled?: boolean; pressed?: boolean; className?: string } = {}) => (
            <button
                type='button'
                className={`forge-commit-tool ${options.className ?? ''} ${options.pressed ? 'forge-commit-tool-pressed' : ''}`}
                title={title}
                aria-label={title}
                aria-pressed={options.pressed}
                disabled={options.enabled === false}
                onClick={onClick}>
                <span className={`codicon ${icon}`} />
            </button>
        );
        const ctrl = isMac() ? '⌘' : 'Ctrl+';
        return (
            <div className='forge-commit-toolbar' role='toolbar' aria-label='Commit actions'>
                {button('codicon-refresh', 'Refresh', () => this.refresh(), { className: 'forge-commit-refresh' })}
                {button('codicon-discard', `Rollback… (${ctrl}${isMac() ? '⌥Z' : 'Alt+Z'})`, () => this.rollbackSelected(), { enabled: hasFiles, className: 'forge-commit-rollback' })}
                {button('codicon-diff', `Show Diff (${ctrl}D)`, () => this.showDiff(), { enabled: !!this.currentFile(), className: 'forge-commit-show-diff' })}
                {button('codicon-list-tree', 'Group by Directory', () => this.toggleGroupByDirectory(), { pressed: this.groupByDirectory, className: 'forge-commit-group-by-directory' })}
                {button('codicon-expand-all', 'Expand All', () => this.expandAll())}
                {button('codicon-collapse-all', 'Collapse All', () => this.collapseAll())}
                {button('codicon-add', 'New Changelist…', () => this.newChangelist(), { className: 'forge-commit-new-changelist' })}
            </div>
        );
    }

    protected renderSummary(): string {
        const files = this.services.changelists.files;
        const included = files.filter(file => this.services.selection.isIncluded(file.path));
        const hunks = this.hunks.count(included, (file, hunk) => this.services.selection.isHunkIncluded(file, hunk));
        return summaryText(included.length, files.length, hunks);
    }

    protected renderPanel(): React.ReactNode {
        const { changelists } = this.services;
        const active = changelists.data.lists.find(list => list.id === changelists.data.activeId);
        const ctrl = isMac() ? '⌘' : 'Ctrl+';
        return (
            <div className='forge-commit-panel'>
                {this.progress ? <CommitProgressStrip progress={this.progress} /> : undefined}
                <div className='forge-commit-panel-row'>
                    <label className='forge-commit-amend'>
                        <input type='checkbox' checked={this.amend} onChange={this.onAmendChange} disabled={this.busy} />
                        <span>Amend</span>
                    </label>
                    <span className='forge-commit-changelist-name'>Changelist: <b>{active?.name ?? ''}</b></span>
                    <button
                        type='button'
                        className='forge-commit-tool forge-commit-history-button'
                        title={`Commit Message History (${ctrl}M)`}
                        aria-label='Commit Message History'
                        onClick={() => this.showMessageHistory().catch(error => console.error('Forge git: history failed', error))}>
                        <span className='codicon codicon-history' />
                    </button>
                </div>
                <textarea
                    ref={this.setMessageElement}
                    className='forge-commit-message'
                    placeholder='Commit Message'
                    aria-label='Commit message'
                    spellCheck={false}
                    onKeyDown={this.onMessageKeyDown}
                    onFocus={() => this.messageFocusKey.set(true)}
                    onBlur={() => this.messageFocusKey.set(false)} />
                <div className='forge-commit-actions'>
                    <button type='button' className='forge-commit-button' disabled={this.busy} onClick={() => this.commit(false)}
                        title={`Commit (${ctrl}Enter)`}>Commit</button>
                    <button type='button' className='forge-commit-push-button' disabled={this.busy} onClick={() => this.commit(true)}
                        title={`Commit and Push (${ctrl}${isMac() ? '⌥K' : 'Alt+K'})`}>Commit and Push…</button>
                    <button
                        type='button'
                        className={`forge-commit-tool forge-commit-options-button ${this.optionsOpen ? 'forge-commit-tool-pressed' : ''}`}
                        title='Commit Options: Run Git hooks, Check TODO, Reformat code, Optimize imports'
                        aria-label='Commit Options'
                        aria-expanded={this.optionsOpen}
                        onClick={() => this.setOptionsOpen(!this.optionsOpen)}>
                        <span className='codicon codicon-gear' />
                    </button>
                    {this.optionsOpen ? (
                        <div className='forge-commit-options' role='group' aria-label='Before commit'
                            onKeyDown={event => {
                                if (event.key === 'Escape') {
                                    event.stopPropagation();
                                    this.setOptionsOpen(false);
                                }
                            }}>
                            <div className='forge-commit-options-title'>Before Commit</div>
                            {COMMIT_OPTIONS.map(option => (
                                <label key={option.preference} className='forge-commit-option'>
                                    <input type='checkbox' checked={this.optionValue(option)} onChange={event => this.setOption(option, event.currentTarget.checked)} />
                                    <span>{option.label}</span>
                                </label>
                            ))}
                        </div>
                    ) : undefined}
                </div>
                <div className='forge-commit-summary' aria-live='polite'>{this.renderSummary()}</div>
            </div>
        );
    }

    /** «Rebasing main (2/5) — Continue · Skip · Abort» while an operation is in progress (rewrite module). */
    protected renderOperationBanner(): React.ReactNode {
        const state = this.services.operationBanner?.state;
        if (!state) {
            return undefined;
        }
        const run = (command: string) => () => {
            this.services.commands.executeCommand(command, state.repo).catch(error => console.error(`Forge git: ${command} failed`, error));
        };
        return (
            <div className='forge-commit-operation-banner' role='status' data-repo={state.repo}>
                <span className='forge-commit-operation-text'>{state.text}</span>
                <button type='button' className='forge-commit-operation-action' data-action='continue' onClick={run(ForgeGitCommands.CONTINUE_OPERATION)}>Continue</button>
                {state.canSkip
                    ? <button type='button' className='forge-commit-operation-action' data-action='skip' onClick={run(ForgeGitCommands.SKIP_OPERATION)}>Skip</button>
                    : undefined}
                <button type='button' className='forge-commit-operation-action' data-action='abort' onClick={run(ForgeGitCommands.ABORT_OPERATION)}>Abort</button>
            </div>
        );
    }

    protected render(): React.ReactNode {
        this.ensureRows();
        const { repositories, changelists } = this.services;
        let body: React.ReactNode;
        if (!changelists.isLoaded) {
            body = <div className='forge-commit-empty'>Loading changes…</div>;
        } else if (repositories.repositories.length === 0) {
            body = <div className='forge-commit-empty'>The project is not under Git.</div>;
        } else {
            body = (
                <div className='forge-commit-tree' onMouseDown={this.onRowMouseDown} onClick={this.onRowClick} onDoubleClick={this.onRowDoubleClick}
                    onDragStart={this.onDragStart}>
                    <CommitVirtualList
                        listRef={this.setListElement}
                        count={this.rows.length}
                        rowHeight={this.rowHeight}
                        renderRow={this.renderRow}
                        revealIndex={this.revealIndex}
                        ariaLabel='Changes'
                        onKeyDown={this.onListKeyDown}
                        onContextMenu={this.onContextMenu}
                        onDragOver={this.onDragOver}
                        onDragLeave={this.onDragLeave}
                        onDrop={this.onDrop} />
                </div>
            );
        }
        return (
            <>
                {this.renderOperationBanner()}
                {this.renderToolbar()}
                {body}
                {this.renderPanel()}
            </>
        );
    }
}
