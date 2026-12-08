import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { BaseWidget, Message, Widget } from '@theia/core/lib/browser/widgets/widget';
import { DiffUris } from '@theia/core/lib/browser/diff-uris';
import { Disposable } from '@theia/core/lib/common/disposable';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { MonacoEditorProvider } from '@theia/monaco/lib/browser/monaco-editor-provider';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import type { LocalHistoryRevision } from '../../common/local-history-protocol.js';
import { formatRevisionTime, moveSelection, revisionLabel } from '../../common/revision-format.js';
import { historyRevisionUri, historyViewId, LocalHistoryEvents, LocalHistoryServerProvider } from '../local-history-api.js';
import { VirtualList } from './virtual-list.js';

export interface HistoryViewServices {
    readonly server: LocalHistoryServerProvider;
    readonly events: LocalHistoryEvents;
    readonly editorProvider: MonacoEditorProvider;
    readonly workspace: MonacoWorkspace;
    readonly messages: MessageService;
    /** Snapshot the file as it is on disk (before a revert). */
    readonly snapshot: (path: string, label: string) => Promise<void>;
}

const KEYS: Readonly<Record<string, 'up' | 'down' | 'home' | 'end' | 'pageUp' | 'pageDown'>> = {
    ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', PageUp: 'pageUp', PageDown: 'pageDown'
};

function themePx(variable: string, fallback: number): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue(variable));
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

function fileName(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1) || path;
}

/**
 * Local History of one file in the editor area (WebStorm's Local History window): the revisions on the
 * left (virtualized, newest first, labels like «Before Checkout»), the diff of the selected revision with
 * the current file on the right (Monaco diff editor; the right side is the live, editable document) and
 * «Revert» on top.
 */
export class LocalHistoryView extends BaseWidget {

    protected readonly fileUri: URI;
    protected revisions: LocalHistoryRevision[] = [];
    protected selected = -1;
    protected loading: Promise<void> | undefined;
    protected diffEditor: MonacoEditor | undefined;
    protected diffToken = 0;

    protected readonly list: VirtualList;
    protected readonly revertButton = element('button', 'theia-button forge-local-history-revert', 'Revert');
    protected readonly refreshButton = element('button', 'theia-button secondary forge-local-history-refresh', 'Refresh');
    protected readonly diffHeader = element('div', 'forge-local-history-diff-header');
    protected readonly diffHost = element('div', 'forge-local-history-diff');
    protected readonly placeholder = element('div', 'forge-local-history-placeholder');
    protected readonly emptyNode = element('div', 'forge-local-history-empty');

    constructor(readonly path: string, protected readonly services: HistoryViewServices) {
        super();
        this.fileUri = URI.fromFilePath(path);
        this.id = historyViewId(path);
        this.title.label = `Local History: ${fileName(path)}`;
        this.title.caption = `Local History of ${path}`;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-history';
        this.addClass('forge-local-history-view');
        this.node.dataset.path = path;
        this.node.tabIndex = -1;

        this.list = new VirtualList({
            className: 'forge-local-history-list',
            rowHeight: themePx('--forge-row-height', 22),
            renderRow: index => this.renderRow(index),
            ariaLabel: 'Revisions'
        });
        this.toDispose.push(this.list);
        this.toDispose.push(Disposable.create(() => this.disposeDiff()));

        const toolbar = element('div', 'forge-local-history-toolbar');
        const pathNode = element('span', 'forge-local-history-path', path);
        pathNode.title = path;
        this.revertButton.type = 'button';
        this.revertButton.title = 'Revert the file to the selected revision';
        this.revertButton.dataset.action = 'revert';
        this.refreshButton.type = 'button';
        this.refreshButton.dataset.action = 'refresh';
        toolbar.append(pathNode, this.refreshButton, this.revertButton);

        const left = element('div', 'forge-local-history-left');
        this.emptyNode.textContent = `No local history for ${fileName(path)} yet: it appears after the file is saved.`;
        left.append(this.list.node, this.emptyNode);
        const right = element('div', 'forge-local-history-right');
        right.append(this.diffHeader, this.diffHost, this.placeholder);
        const body = element('div', 'forge-local-history-body');
        body.append(left, right);
        this.node.append(toolbar, body);

        this.addEventListener(this.revertButton, 'click', () => this.revertSelected());
        this.addEventListener(this.refreshButton, 'click', () => this.reload());
        this.addEventListener(this.list.node, 'mousedown', event => {
            const index = this.list.indexAt(event.target);
            if (index >= 0) {
                this.select(index);
            }
        });
        this.addEventListener(this.list.node, 'keydown', event => this.handleKey(event));
        const observer = new ResizeObserver(() => this.layoutDiff());
        observer.observe(this.diffHost);
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
        this.toDispose.push(services.events.onDidSnapshot(snapshotPath => {
            if (snapshotPath === path) {
                this.reload();
            }
        }));
        this.updateState();
    }

    /** Reloads the revisions, keeping the selected one (the newest when nothing was selected). */
    reload(): Promise<void> {
        if (!this.loading) {
            this.loading = this.doReload().finally(() => {
                this.loading = undefined;
            });
        }
        return this.loading;
    }

    protected async doReload(): Promise<void> {
        const selectedId = this.revisions[this.selected]?.id;
        let revisions: LocalHistoryRevision[];
        try {
            revisions = await this.services.server().getHistory(this.path);
        } catch (error) {
            this.services.messages.error(`Local History: ${error instanceof Error ? error.message : String(error)}`);
            return;
        }
        if (this.isDisposed) {
            return;
        }
        this.revisions = revisions;
        this.node.dataset.revisions = String(revisions.length);
        this.list.setCount(revisions.length);
        const keep = selectedId !== undefined ? revisions.findIndex(revision => revision.id === selectedId) : -1;
        const index = keep >= 0 ? keep : revisions.length > 0 ? 0 : -1;
        if (index !== this.selected || keep < 0) {
            this.select(index, true);
        } else {
            this.list.refresh();
            this.updateState();
        }
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.list.node.focus();
        // Git operations snapshot in the backend: show their revisions when the view comes back.
        this.reload();
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.layoutDiff();
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.list.refresh();
        this.layoutDiff();
    }

    protected renderRow(index: number): HTMLElement {
        const revision = this.revisions[index];
        const row = element('div', 'forge-local-history-row');
        row.setAttribute('role', 'option');
        row.dataset.revisionId = revision.id;
        row.dataset.kind = revision.kind;
        const selected = index === this.selected;
        row.setAttribute('aria-selected', String(selected));
        if (selected) {
            row.classList.add('selected');
        }
        const time = element('span', 'forge-local-history-time', formatRevisionTime(revision.time, Date.now()));
        time.title = new Date(revision.time).toLocaleString();
        row.append(time);
        const label = revisionLabel(revision);
        if (label) {
            const labelNode = element('span', `forge-local-history-label forge-local-history-label-${revision.kind}`, label);
            labelNode.title = label;
            row.append(labelNode);
        }
        return row;
    }

    protected handleKey(event: KeyboardEvent): void {
        const key = KEYS[event.key];
        if (!key) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const next = moveSelection(this.selected, this.revisions.length, key, this.list.pageSize);
        if (next !== this.selected) {
            this.select(next);
        }
    }

    protected select(index: number, force = false): void {
        if (index === this.selected && !force) {
            return;
        }
        this.selected = index;
        this.list.refresh();
        this.list.scrollToIndex(index);
        this.updateState();
        this.showDiff();
    }

    protected updateState(): void {
        const revision = this.revisions[this.selected];
        this.revertButton.disabled = !revision || !revision.hasContent;
        this.emptyNode.style.display = this.revisions.length === 0 && !this.loadingFirst ? '' : 'none';
        this.list.node.style.display = this.revisions.length === 0 ? 'none' : '';
    }

    protected get loadingFirst(): boolean {
        return this.node.dataset.revisions === undefined;
    }

    protected async showDiff(): Promise<void> {
        const token = ++this.diffToken;
        const revision = this.revisions[this.selected];
        if (!revision) {
            this.disposeDiff();
            this.setPlaceholder(this.revisions.length === 0 ? '' : 'Select a revision');
            this.diffHeader.textContent = '';
            return;
        }
        const when = formatRevisionTime(revision.time, Date.now());
        this.diffHeader.textContent = `${when}${revision.label ? ` (${revision.label})` : ''} ↔ Current`;
        if (!revision.hasContent || revision.binary) {
            this.disposeDiff();
            this.setPlaceholder(revision.binary ? 'Binary content: no diff (Revert restores the file).' : 'The file has no saved content at this label.');
            return;
        }
        const uri = DiffUris.encode(historyRevisionUri(this.path, revision.id), this.fileUri);
        let editor: MonacoEditor;
        try {
            editor = await this.services.editorProvider.get(uri);
        } catch (error) {
            if (token === this.diffToken) {
                this.disposeDiff();
                this.setPlaceholder(`Cannot show the diff: ${error instanceof Error ? error.message : String(error)}`);
            }
            return;
        }
        if (token !== this.diffToken || this.isDisposed) {
            editor.dispose();
            return;
        }
        this.disposeDiff();
        this.setPlaceholder(undefined);
        this.diffEditor = editor;
        editor.node.classList.add('forge-local-history-diff-editor');
        this.diffHost.append(editor.node);
        this.layoutDiff();
    }

    protected setPlaceholder(text: string | undefined): void {
        this.placeholder.textContent = text ?? '';
        this.placeholder.style.display = text ? '' : 'none';
        this.diffHost.style.display = text === undefined ? '' : 'none';
    }

    protected layoutDiff(): void {
        const editor = this.diffEditor;
        if (editor && this.diffHost.clientWidth > 0 && this.diffHost.clientHeight > 0) {
            editor.setSize({ width: this.diffHost.clientWidth, height: this.diffHost.clientHeight });
        }
    }

    protected disposeDiff(): void {
        const editor = this.diffEditor;
        this.diffEditor = undefined;
        if (editor) {
            editor.node.remove();
            editor.dispose();
        }
    }

    /** Restores the selected revision: through the open document (Ctrl+Z undoes it) or, for binaries, the backend. */
    protected async revertSelected(): Promise<void> {
        const revision = this.revisions[this.selected];
        if (!revision || !revision.hasContent) {
            return;
        }
        const dialog = new ConfirmDialog({
            title: 'Revert',
            msg: `Revert ${fileName(this.path)} to the revision of ${formatRevisionTime(revision.time, Date.now())}?`,
            ok: 'Revert',
            cancel: 'Cancel',
            maxWidth: 520
        });
        dialog.addClass('forge-local-history-revert-dialog');
        if (await dialog.open() !== true) {
            return;
        }
        try {
            await this.services.snapshot(this.path, 'Before Revert');
            const model = revision.binary ? undefined : this.services.workspace.getTextDocument(this.fileUri.toString());
            const content = model ? await this.services.server().getContent(this.path, revision.id) : undefined;
            if (model && content !== undefined) {
                const text = model.textEditorModel;
                text.pushStackElement();
                text.pushEditOperations([], [{ range: text.getFullModelRange(), text: content }], () => null);
                text.pushStackElement();
                await model.save();
            } else if (!await this.services.server().revert(this.path, revision.id)) {
                this.services.messages.error(`Local History: the revision of ${fileName(this.path)} is no longer available.`);
            }
        } catch (error) {
            this.services.messages.error(`Local History: revert failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        await this.reload();
    }
}
