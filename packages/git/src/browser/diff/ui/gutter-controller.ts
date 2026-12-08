import * as monaco from '@theia/monaco-editor-core';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import type { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeGitCommands } from '@forge/core';
import { GitLineChange, GitLineChangeKind, GitRepository, GitStatus, LARGE_DIFF_BYTES } from '../../../common/git-protocol.js';
import type { GitOpenDiffArgs, GitRepositories } from '../../git-frontend-api.js';
import { adjacentChangeIndex, changeIndexAtLine, gutterDecorations } from '../logic/gutter-ranges.js';
import { rollbackEdit } from '../logic/rollback-edit.js';
import { GutterPeek } from './gutter-peek.js';

export interface GutterServices {
    readonly repositories: GitRepositories;
    readonly commands: CommandRegistry;
}

/** Typing pauses this long before the text goes to the backend (spec: debounce 300 ms). */
const CONTENT_DELAY = 300;
const STATUS_DELAY = 50;

/** Overview ruler / minimap colours: the Forge tokens the themes map editorGutter.* to. */
const RULER_COLOR: Record<GitLineChangeKind, string> = {
    added: 'forge.success',
    modified: 'forge.link',
    deleted: 'forge.error'
};

/**
 * The change gutter of one editor: line changes against HEAD from the backend (GitServer.getLineChanges,
 * the diff runs there), decorations, and the peek with Rollback on a click.
 */
export class GutterController implements Disposable {

    protected readonly toDispose = new DisposableCollection();
    protected readonly control: monaco.editor.IStandaloneCodeEditor;
    protected readonly decorations: monaco.editor.IEditorDecorationsCollection;
    protected changes: readonly GitLineChange[] = [];
    /** Model version the changes were computed for. */
    protected changesVersion = -1;
    protected timer: number | undefined;
    protected request = 0;
    /** A recompute was skipped while the editor was hidden. */
    protected stale = false;
    protected statusKey: string | undefined;
    protected peek: GutterPeek | undefined;

    constructor(
        readonly widget: EditorWidget,
        readonly editor: MonacoEditor,
        readonly repository: GitRepository,
        /** Repository-relative path. */
        readonly path: string,
        protected readonly services: GutterServices
    ) {
        this.control = editor.getControl();
        this.decorations = this.control.createDecorationsCollection();
        this.statusKey = this.statusKeyOf(services.repositories.getStatus(repository.root));

        this.toDispose.push(editor.document.onDidChangeContent(() => this.schedule(CONTENT_DELAY)));
        this.toDispose.push(editor.document.onDidSaveModel(() => this.schedule(0)));
        this.toDispose.push(services.repositories.onDidChangeStatus(status => this.handleStatus(status)));
        this.toDispose.push(widget.onDidChangeVisibility(visible => {
            if (visible && this.stale) {
                this.schedule(0);
            }
        }));
        this.toDispose.push(this.control.onMouseDown(event => this.handleMouseDown(event)));
        this.toDispose.push(this.control.onKeyDown(event => {
            if (event.keyCode === monaco.KeyCode.Escape && this.peek?.isVisible) {
                event.preventDefault();
                event.stopPropagation();
                this.closePeek();
            }
        }));
        this.toDispose.push(Disposable.create(() => {
            window.clearTimeout(this.timer);
            this.peek?.dispose();
            this.decorations.clear();
        }));
        this.schedule(0);
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected schedule(delay: number): void {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => this.compute(), delay);
    }

    protected handleStatus(status: GitStatus): void {
        if (status.repo !== this.repository.root) {
            return;
        }
        // Only HEAD moving or this file's state changing can change its gutter; other files' saves cannot.
        const key = this.statusKeyOf(status);
        if (key === this.statusKey) {
            return;
        }
        this.statusKey = key;
        this.schedule(STATUS_DELAY);
    }

    protected statusKeyOf(status: GitStatus | undefined): string | undefined {
        if (!status) {
            return undefined;
        }
        const change = status.changes.find(candidate => candidate.path === this.path);
        return `${status.branch.oid ?? ''}|${change?.xy ?? ''}|${status.operation ?? ''}`;
    }

    protected async compute(): Promise<void> {
        this.timer = undefined;
        if (this.toDispose.disposed) {
            return;
        }
        if (!this.widget.isVisible) {
            this.stale = true;
            return;
        }
        this.stale = false;
        const model = this.control.getModel();
        if (!model || model.isDisposed()) {
            return;
        }
        const version = model.getVersionId();
        // Huge files: no 5 MB of text over RPC on every pause in typing; the backend diffs the saved file.
        const large = model.getValueLength() > LARGE_DIFF_BYTES;
        if (large && this.editor.document.dirty) {
            this.render([], version);
            return;
        }
        const request = ++this.request;
        let changes: readonly GitLineChange[];
        try {
            const result = await this.services.repositories.server.getLineChanges({
                repo: this.repository.root,
                path: this.path,
                text: large ? undefined : model.getValue()
            });
            changes = result.changes;
        } catch (error) {
            console.warn('Forge: could not compute the change gutter of', this.path, error);
            return;
        }
        // Edited meanwhile: the next scheduled compute brings matching lines.
        if (request !== this.request || this.toDispose.disposed || model.isDisposed() || model.getVersionId() !== version) {
            return;
        }
        this.render(changes, version);
    }

    protected render(changes: readonly GitLineChange[], version: number): void {
        const model = this.control.getModel();
        if (!model) {
            return;
        }
        const previous = this.peek?.isVisible ? this.peek.change : undefined;
        this.changes = changes;
        this.changesVersion = version;
        const lineCount = model.getLineCount();
        this.decorations.set(gutterDecorations(changes, lineCount).map(spec => ({
            range: new monaco.Range(spec.startLine, 1, spec.endLine, 1),
            options: {
                description: 'forge-git-gutter',
                isWholeLine: true,
                linesDecorationsClassName: spec.className,
                overviewRuler: { color: { id: RULER_COLOR[spec.kind] }, position: monaco.editor.OverviewRulerLane.Left },
                minimap: { color: { id: RULER_COLOR[spec.kind] }, position: monaco.editor.MinimapPosition.Gutter }
            }
        })));
        if (previous) {
            // Keep the peek on its change if that is still there, else close it.
            const index = changes.findIndex(change => change.kind === previous.kind && change.startLine === previous.startLine);
            if (index >= 0) {
                this.showPeek(index);
            } else {
                this.peek?.hide();
            }
        }
    }

    protected handleMouseDown(event: monaco.editor.IEditorMouseEvent): void {
        const target = event.target;
        if (target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || !target.position) {
            return;
        }
        const node = target.element;
        if (!node || !node.classList.contains('forge-gutter')) {
            return;
        }
        const model = this.control.getModel();
        if (!model) {
            return;
        }
        const index = changeIndexAtLine(this.changes, target.position.lineNumber, model.getLineCount());
        if (index < 0) {
            return;
        }
        event.event.preventDefault();
        event.event.stopPropagation();
        if (this.peek?.isVisible && this.peek.index === index) {
            this.closePeek();
        } else {
            this.showPeek(index);
        }
    }

    protected showPeek(index: number): void {
        const change = this.changes[index];
        if (!change) {
            return;
        }
        if (!this.peek) {
            this.peek = new GutterPeek(this.control, {
                rollback: () => this.rollback(),
                navigate: direction => this.navigate(direction),
                showDiff: () => this.showDiff(),
                close: () => this.closePeek()
            });
        }
        this.peek.show(change, index, this.changes.length);
    }

    protected closePeek(): void {
        this.peek?.hide();
        this.control.focus();
    }

    protected navigate(direction: 1 | -1): void {
        const index = adjacentChangeIndex(this.changes.length, this.peek?.index ?? -1, direction);
        if (index >= 0) {
            this.showPeek(index);
        }
    }

    /** Puts the HEAD lines of the peeked change back: one model edit, undone with Ctrl+Z. */
    protected rollback(): void {
        const change = this.peek?.change;
        const model = this.control.getModel();
        if (!change || !model || this.control.getOption(monaco.editor.EditorOption.readOnly)) {
            return;
        }
        if (model.getVersionId() !== this.changesVersion) {
            // The lines moved since the gutter was computed: refresh first, the user clicks again.
            this.schedule(0);
            return;
        }
        const edit = rollbackEdit(change, {
            lineCount: model.getLineCount(),
            lineLength: line => model.getLineLength(line),
            eol: model.getEOL()
        });
        this.closePeek();
        if (!edit) {
            return;
        }
        this.control.pushUndoStop();
        this.control.executeEdits('forge.git.rollbackChange', [{
            range: new monaco.Range(edit.startLine, edit.startColumn, edit.endLine, edit.endColumn),
            text: edit.text,
            forceMoveMarkers: true
        }]);
        this.control.pushUndoStop();
        this.schedule(0);
    }

    protected showDiff(): void {
        const change = this.peek?.change;
        const args: GitOpenDiffArgs = {
            repo: this.repository.root,
            path: this.path,
            line: change ? Math.max(1, change.startLine) : undefined
        };
        this.closePeek();
        this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, args).catch(error =>
            console.error('Forge: could not open the diff', error));
    }
}
