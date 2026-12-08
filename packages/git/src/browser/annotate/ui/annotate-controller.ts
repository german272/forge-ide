import * as monaco from '@theia/monaco-editor-core';
import { CommandRegistry } from '@theia/core/lib/common/command';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { MessageService } from '@theia/core/lib/common/message-service';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import type { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeGitCommands } from '@forge/core';
import type { GitBlame, GitBlameCommit } from '../../../common/git-advanced-protocol.js';
import { GitRepository, GitStatus, LARGE_DIFF_BYTES } from '../../../common/git-protocol.js';
import type { GitRepositories, GitShowInLogArgs } from '../../git-frontend-api.js';
import { ageLevels, annotationBlocks, annotationChars, commitHoverMarkdown, lineNumberChars, lineNumberHtml } from '../annotate-model.js';

export interface AnnotateServices {
    readonly repositories: GitRepositories;
    readonly commands: CommandRegistry;
    readonly messages: MessageService;
}

/** Typing pauses this long before the text is blamed again. */
const EDIT_DELAY = 500;
const STATUS_DELAY = 100;
const DECORATION = 'forge-annotate';
const ACTIVE_CLASS = 'forge-annotate-on';

interface BlockAtLine {
    readonly startLine: number;
    readonly commit: GitBlameCommit;
}

/**
 * Annotations (git blame) of one editor, WebStorm-like: author and date in front of the line numbers. The
 * line number column is widened (`lineNumbersMinChars`) and rendered by our function (`lineNumbers`), which
 * puts the annotation of the first line of each commit block in front of the number. Blocks are decorations
 * (`lineNumberClassName` tints them by age, `lineNumberHoverMessage` is the hover), so they follow edits until
 * the debounced re-blame of the editor text. A click on the annotation shows the commit in the Log.
 */
export class AnnotateController implements Disposable {

    protected readonly toDispose = new DisposableCollection();
    protected readonly control: monaco.editor.IStandaloneCodeEditor;
    protected readonly decorations: monaco.editor.IEditorDecorationsCollection;
    protected readonly savedLineNumbers: monaco.editor.LineNumbersType | undefined;
    protected readonly savedMinChars: number | undefined;
    protected readonly onDisposeEmitter = new Emitter<void>();
    readonly onDispose: Event<void> = this.onDisposeEmitter.event;

    protected blame: GitBlame | undefined;
    /** Decoration id → index into blame.commits. */
    protected blockCommits = new Map<string, number>();
    protected minChars = 0;
    protected timer: number | undefined;
    protected request = 0;
    protected stale = false;
    protected statusKey: string | undefined;
    protected disposed = false;

    constructor(
        readonly widget: EditorWidget,
        readonly editor: MonacoEditor,
        readonly repository: GitRepository,
        /** Repository-relative path. */
        readonly path: string,
        protected readonly services: AnnotateServices
    ) {
        this.control = editor.getControl();
        const raw = this.control.getRawOptions();
        this.savedLineNumbers = raw.lineNumbers;
        this.savedMinChars = raw.lineNumbersMinChars;
        this.decorations = this.control.createDecorationsCollection();
        this.statusKey = this.statusKeyOf(services.repositories.getStatus(repository.root));

        this.control.getContainerDomNode().classList.add(ACTIVE_CLASS);
        this.applyWidth(annotationChars([]));
        this.control.updateOptions({ lineNumbers: this.renderLineNumber });

        this.toDispose.push(editor.document.onDidChangeContent(() => this.schedule(EDIT_DELAY)));
        this.toDispose.push(editor.document.onDidSaveModel(() => this.schedule(0)));
        this.toDispose.push(services.repositories.onDidChangeStatus(status => this.handleStatus(status)));
        this.toDispose.push(widget.onDidChangeVisibility(visible => {
            if (visible && this.stale) {
                this.schedule(0);
            }
        }));
        this.listenToClicks();
        this.schedule(0);
    }

    get isDisposed(): boolean {
        return this.disposed;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        window.clearTimeout(this.timer);
        this.toDispose.dispose();
        if (!this.widget.isDisposed) {
            try {
                this.decorations.clear();
                this.control.getContainerDomNode().classList.remove(ACTIVE_CLASS);
                this.control.updateOptions({ lineNumbers: this.savedLineNumbers ?? 'on', lineNumbersMinChars: this.savedMinChars ?? 5 });
            } catch (error) {
                console.warn('Forge: could not restore the line numbers after annotate', error);
            }
        }
        this.onDisposeEmitter.fire();
        this.onDisposeEmitter.dispose();
    }

    /** Monaco's custom line number renderer: returns the HTML of the cell (see lineNumberHtml). */
    protected readonly renderLineNumber = (lineNumber: number): string => {
        const block = this.blockAt(lineNumber);
        return lineNumberHtml(lineNumber, block?.commit, block?.startLine === lineNumber);
    };

    protected blockAt(lineNumber: number): BlockAtLine | undefined {
        const blame = this.blame;
        if (!blame || this.blockCommits.size === 0) {
            return undefined;
        }
        for (const decoration of this.control.getLineDecorations(lineNumber) ?? []) {
            const index = this.blockCommits.get(decoration.id);
            const commit = index === undefined ? undefined : blame.commits[index];
            if (commit) {
                return { startLine: decoration.range.startLineNumber, commit };
            }
        }
        return undefined;
    }

    protected schedule(delay: number): void {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
            this.compute().catch(error => console.error('Forge: annotate failed', error));
        }, delay);
    }

    protected handleStatus(status: GitStatus): void {
        if (status.repo !== this.repository.root) {
            return;
        }
        // A commit (HEAD moves) or this file's state changing changes the blame; other files cannot.
        const key = this.statusKeyOf(status);
        if (key !== this.statusKey) {
            this.statusKey = key;
            this.schedule(STATUS_DELAY);
        }
    }

    protected statusKeyOf(status: GitStatus | undefined): string | undefined {
        if (!status) {
            return undefined;
        }
        const change = status.changes.find(candidate => candidate.path === this.path);
        return `${status.branch.oid ?? ''}|${change?.xy ?? ''}`;
    }

    protected async compute(): Promise<void> {
        this.timer = undefined;
        if (this.disposed) {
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
        // Huge files: blame the saved file instead of sending megabytes of text on every pause in typing.
        const text = model.getValueLength() > LARGE_DIFF_BYTES ? undefined : model.getValue();
        const request = ++this.request;
        let blame: GitBlame;
        try {
            blame = await this.services.repositories.server.blame({ repo: this.repository.root, path: this.path, text });
        } catch (error) {
            if (this.disposed || request !== this.request) {
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            if (!this.blame) {
                this.services.messages.error(`Annotate failed: ${message}`);
                this.dispose();
            } else {
                console.warn('Forge: could not update the annotations of', this.path, error);
            }
            return;
        }
        // Edited meanwhile: the next scheduled blame brings matching lines.
        if (this.disposed || request !== this.request || model.isDisposed() || model.getVersionId() !== version) {
            return;
        }
        this.render(blame, model);
    }

    protected render(blame: GitBlame, model: monaco.editor.ITextModel): void {
        const lineCount = model.getLineCount();
        const blocks = annotationBlocks(blame.lines, lineCount);
        const levels = ageLevels(blame.commits);
        const hovers: monaco.IMarkdownString[] = blame.commits.map(commit => ({ value: commitHoverMarkdown(commit) }));
        this.blame = blame;
        const ids = this.decorations.set(blocks.map(block => {
            const level = levels[block.commit] ?? -1;
            return {
                range: new monaco.Range(block.startLine, 1, block.endLine, model.getLineMaxColumn(block.endLine)),
                options: {
                    description: DECORATION,
                    lineNumberClassName: level < 0 ? 'forge-annotate-line forge-annotate-uncommitted' : `forge-annotate-line forge-annotate-age-${level}`,
                    lineNumberHoverMessage: hovers[block.commit],
                    stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
                }
            };
        }));
        this.blockCommits = new Map(ids.map((id, index) => [id, blocks[index].commit]));
        this.applyWidth(annotationChars(blame.commits), lineCount);
    }

    protected applyWidth(annotation: number, lineCount: number = this.control.getModel()?.getLineCount() ?? 1): void {
        const chars = lineNumberChars(annotation, lineCount);
        if (chars !== this.minChars) {
            this.minChars = chars;
            this.control.updateOptions({ lineNumbersMinChars: chars });
        }
    }

    /**
     * A click on an annotation shows its commit in the Log. Captured before Monaco's own pointer handling,
     * so the click does not also select the line; right clicks keep the line number context menu.
     */
    protected listenToClicks(): void {
        // The container, not getDomNode(): Monaco rewrites the class names of its own root on focus / options.
        const node = this.control.getContainerDomNode();
        const onAnnotation = (event: MouseEvent): boolean =>
            event.button === 0 && event.target instanceof Element && !!event.target.closest('.forge-annotate-text');
        const onPointerDown = (event: PointerEvent): void => {
            if (!onAnnotation(event)) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            this.showInLog(event.clientX, event.clientY);
        };
        const swallow = (event: MouseEvent): void => {
            if (onAnnotation(event)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };
        node.addEventListener('pointerdown', onPointerDown, true);
        node.addEventListener('mousedown', swallow, true);
        this.toDispose.push(Disposable.create(() => {
            node.removeEventListener('pointerdown', onPointerDown, true);
            node.removeEventListener('mousedown', swallow, true);
        }));
    }

    protected showInLog(clientX: number, clientY: number): void {
        const line = this.control.getTargetAtClientPoint(clientX, clientY)?.position?.lineNumber;
        const block = line === undefined ? undefined : this.blockAt(line);
        if (!block || block.commit.uncommitted) {
            return;
        }
        const args: GitShowInLogArgs = { repo: this.repository.root, oid: block.commit.oid };
        this.services.commands.executeCommand(ForgeGitCommands.SHOW_LOG, args)
            .catch(error => this.services.messages.error(`Could not show the commit in the Log: ${error instanceof Error ? error.message : String(error)}`));
    }
}
