import * as monaco from '@theia/monaco-editor-core';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { LineMatch } from '../../common/search-protocol.js';
import { findOccurrences } from '../../common/text-search.js';
import { FindServices } from './find-services.js';

const MAX_DECORATIONS = 5000;

/**
 * Editable Monaco preview of a result file (popup and Find window): scrolled to the selected
 * match, every match highlighted. It edits the shared text model, so changes show up in open
 * editors; a file that had no unsaved changes is saved when the preview moves on or closes.
 */
export class PreviewEditor implements Disposable {

    protected editor: MonacoEditor | undefined;
    protected fileUri: string | undefined;
    protected wasDirty = false;
    protected generation = 0;
    protected regex: RegExp | undefined;
    protected match: LineMatch | undefined;
    protected decorations: monaco.editor.IEditorDecorationsCollection | undefined;
    protected readonly editorDisposables = new DisposableCollection();
    protected readonly resizeObserver: ResizeObserver;
    protected decorateTimer: number | undefined;

    constructor(protected readonly services: FindServices, protected readonly host: HTMLElement) {
        this.resizeObserver = new ResizeObserver(() => this.layout());
        this.resizeObserver.observe(host);
    }

    get currentUri(): string | undefined {
        return this.fileUri;
    }

    /** Shows a file scrolled to `match` with every occurrence of `regex` highlighted. */
    async show(fileUri: string, match: LineMatch | undefined, regex: RegExp | undefined): Promise<void> {
        const generation = ++this.generation;
        this.regex = regex;
        this.match = match;
        if (this.fileUri !== fileUri || !this.editor) {
            this.release();
            this.fileUri = fileUri;
            // Each editor gets its own node: a released one may still be saving while the next is shown.
            const node = document.createElement('div');
            node.className = 'forge-find-preview-editor';
            this.host.appendChild(node);
            let editor: MonacoEditor;
            try {
                editor = await this.services.editorProvider.createInline(new URI(fileUri), node, {
                    readOnly: false,
                    lineNumbers: 'on',
                    lineNumbersMinChars: 4,
                    lineDecorationsWidth: 12,
                    folding: false,
                    glyphMargin: false,
                    wordWrap: 'off',
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    renderLineHighlight: 'line',
                    selectionHighlight: false,
                    occurrencesHighlight: 'off',
                    overviewRulerLanes: 1,
                    scrollbar: { horizontal: 'auto', vertical: 'auto', alwaysConsumeMouseWheel: false },
                    fixedOverflowWidgets: true
                });
            } catch (error) {
                node.remove();
                console.warn(`Forge: no preview for ${fileUri}`, error);
                return;
            }
            if (generation !== this.generation) {
                editor.dispose();
                node.remove();
                return;
            }
            this.editor = editor;
            this.wasDirty = editor.document.dirty;
            this.decorations = editor.getControl().createDecorationsCollection();
            this.editorDisposables.push(editor.document.onDidChangeContent(() => this.scheduleDecorate()));
            this.layout();
        }
        this.reveal();
        this.decorate();
    }

    clear(): void {
        this.generation++;
        this.release();
        this.fileUri = undefined;
    }

    layout(): void {
        if (this.editor && this.host.offsetParent !== null) {
            this.editor.setSize({ width: this.host.clientWidth, height: this.host.clientHeight });
        }
    }

    focus(): void {
        this.editor?.focus();
    }

    dispose(): void {
        this.resizeObserver.disconnect();
        this.clear();
    }

    protected reveal(): void {
        const control = this.editor?.getControl();
        const match = this.match;
        if (!control || !match) {
            return;
        }
        const range = new monaco.Range(match.line, match.column + 1, match.line, match.column + match.length + 1);
        control.revealRangeInCenter(range, monaco.editor.ScrollType.Immediate);
        control.setSelection(range);
    }

    protected scheduleDecorate(): void {
        if (this.decorateTimer === undefined) {
            this.decorateTimer = window.setTimeout(() => {
                this.decorateTimer = undefined;
                this.decorate();
            }, 100);
        }
    }

    protected decorate(): void {
        const editor = this.editor;
        if (!editor || !this.decorations) {
            return;
        }
        const textModel = editor.document.textEditorModel;
        const match = this.match;
        const occurrences = this.regex ? findOccurrences(textModel.getValue(), this.regex, MAX_DECORATIONS) : [];
        this.decorations.set(occurrences.map(occurrence => {
            const start = textModel.getPositionAt(occurrence.start);
            const end = textModel.getPositionAt(occurrence.end);
            const current = !!match && start.lineNumber === match.line && start.column === match.column + 1;
            return {
                range: monaco.Range.fromPositions(start, end),
                options: {
                    inlineClassName: current ? 'forge-find-preview-match forge-find-preview-match-current' : 'forge-find-preview-match',
                    overviewRuler: { color: { id: 'editorOverviewRuler.findMatchForeground' }, position: monaco.editor.OverviewRulerLane.Center }
                }
            };
        }));
    }

    /** Disposes the editor; saves the file if the preview was the one that made it dirty. */
    protected release(): void {
        const editor = this.editor;
        this.editor = undefined;
        this.decorations = undefined;
        if (this.decorateTimer !== undefined) {
            window.clearTimeout(this.decorateTimer);
            this.decorateTimer = undefined;
        }
        this.editorDisposables.dispose();
        if (!editor) {
            return;
        }
        editor.node.remove();
        const uri = editor.document.uri;
        const openElsewhere = this.services.editorManager.all.some(widget => widget.getResourceUri()?.toString() === uri);
        if (!this.wasDirty && editor.document.dirty && !openElsewhere) {
            // Keep the model alive (the editor holds its reference) until it is written.
            editor.document.save()
                .catch(error => console.error(`Forge: could not save ${uri}`, error))
                .finally(() => editor.dispose());
        } else {
            editor.dispose();
        }
    }
}
