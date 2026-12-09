import * as monaco from '@theia/monaco-editor-core';
import { Message, MessageHook, MessageLoop } from '@theia/core/shared/@lumino/messaging';
import { Widget } from '@theia/core/shared/@lumino/widgets';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import type { EditorWidget } from '@theia/editor/lib/browser/editor-widget';
import type { MonacoDiffEditor } from '@theia/monaco/lib/browser/monaco-diff-editor';
import { GitHunk, LARGE_DIFF_BYTES } from '../../../common/git-protocol.js';
import type { CommitSelection, GitOpenDiffArgs, GitRepositories } from '../../git-frontend-api.js';
import type { DiffUiHooks } from '../diff-api.js';
import { changeCounterText, ChangeRange, changeRangeOf, targetChangeIndex } from '../logic/change-navigation.js';
import { layoutHunkAnchors } from '../logic/hunk-anchors.js';
import {
    DEFAULT_LEFT_REF, DiffSides, joinRepoPath, resolveDiffSides, revisionLabel, shortOid, WORKING_COPY
} from '../logic/revision-query.js';
import { DiffLook } from './diff-look.js';
import { button, element } from './dom.js';

/** The remembered toolbar toggles (DIFF_* preferences), shared by all diff editors. */
export interface DiffViewState {
    readonly sideBySide: boolean;
    readonly ignoreWhitespace: boolean;
    readonly collapseUnchanged: boolean;
}

export interface DiffSessionServices {
    readonly repositories: GitRepositories;
    /** Absent when git-frontend-module is not loaded: no hunk checkboxes then. */
    readonly commitSelection: CommitSelection | undefined;
    readonly hooks: DiffUiHooks;
    state(): DiffViewState;
    /** A toolbar toggle changed the state: remember it and apply it to every diff editor. */
    updateState(change: Partial<DiffViewState>): void;
}

const STATUS_REFRESH_DELAY = 200;

/**
 * One Forge diff editor: the toolbar and the side labels above Monaco's diff, hunk checkboxes on the
 * working copy side, F7 navigation with the "change N of M" counter, the `forgeDiffFocus` key and the
 * progress overlay while a large diff is computed.
 */
export class DiffSession implements Disposable {

    protected readonly toDispose = new DisposableCollection();
    protected readonly diff: monaco.editor.IStandaloneDiffEditor;
    protected args: GitOpenDiffArgs;
    protected sides: DiffSides;

    protected readonly header: HTMLElement;
    protected readonly sideBySideButton: HTMLButtonElement;
    protected readonly unifiedButton: HTMLButtonElement;
    protected readonly whitespaceButton: HTMLButtonElement;
    protected readonly collapseButton: HTMLButtonElement;
    protected readonly counter: HTMLElement;
    protected readonly previousButton: HTMLButtonElement;
    protected readonly nextButton: HTMLButtonElement;
    protected readonly leftLabel: HTMLElement;
    protected readonly rightLabel: HTMLElement;
    protected progress: HTMLElement | undefined;
    protected readonly look: DiffLook;

    protected readonly large: boolean;
    protected diffComputed = false;
    protected pendingLine: number | undefined;
    protected focused = false;

    protected hunkWidgets: HunkCheckbox[] = [];
    protected hunkDecorationIds: string[] = [];
    protected hunkRequest = 0;
    protected hunkTimer: number | undefined;
    protected statusKey: string | undefined;

    constructor(
        readonly widget: EditorWidget,
        readonly editor: MonacoDiffEditor,
        args: GitOpenDiffArgs,
        protected readonly services: DiffSessionServices
    ) {
        this.diff = editor.diffEditor;
        this.args = args;
        this.sides = resolveDiffSides(args);
        const original = this.diff.getOriginalEditor().getModel();
        const modified = this.diff.getModifiedEditor().getModel();
        this.large = Math.max(original?.getValueLength() ?? 0, modified?.getValueLength() ?? 0) > LARGE_DIFF_BYTES;

        this.sideBySideButton = button('forge-diff-mode-button', 'Side-by-side', () => this.services.updateState({ sideBySide: true }));
        this.sideBySideButton.dataset.forgeDiffMode = 'side-by-side';
        this.sideBySideButton.setAttribute('role', 'radio');
        this.unifiedButton = button('forge-diff-mode-button', 'Unified', () => this.services.updateState({ sideBySide: false }));
        this.unifiedButton.dataset.forgeDiffMode = 'unified';
        this.unifiedButton.setAttribute('role', 'radio');
        const mode = element('div', 'forge-diff-mode', this.sideBySideButton, this.unifiedButton);
        mode.setAttribute('role', 'radiogroup');
        mode.setAttribute('aria-label', 'Diff view');
        this.whitespaceButton = button('forge-diff-toggle forge-diff-whitespace', '',
            () => this.services.updateState({ ignoreWhitespace: !this.services.state().ignoreWhitespace }));
        this.collapseButton = button('forge-diff-toggle forge-diff-collapse', 'Collapse unchanged',
            () => this.services.updateState({ collapseUnchanged: !this.services.state().collapseUnchanged }));
        this.counter = element('span', 'forge-diff-counter');
        this.counter.setAttribute('aria-live', 'polite');
        this.previousButton = button('forge-diff-icon-button forge-diff-prev', '', () => this.navigate(-1));
        this.previousButton.append(element('span', 'codicon codicon-arrow-up'));
        this.previousButton.setAttribute('aria-label', 'Previous change (Shift+F7)');
        this.previousButton.title = 'Previous change (Shift+F7)';
        this.nextButton = button('forge-diff-icon-button forge-diff-next', '', () => this.navigate(1));
        this.nextButton.append(element('span', 'codicon codicon-arrow-down'));
        this.nextButton.setAttribute('aria-label', 'Next change (F7)');
        this.nextButton.title = 'Next change (F7)';
        const toolbar = element('div', 'forge-diff-toolbar',
            mode, this.whitespaceButton, this.collapseButton, element('div', 'forge-diff-spacer'),
            this.counter, this.previousButton, this.nextButton);
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', 'Diff');
        this.leftLabel = element('div', 'forge-diff-side forge-diff-side-left');
        this.rightLabel = element('div', 'forge-diff-side forge-diff-side-right');
        const sidesRow = element('div', 'forge-diff-sides', this.leftLabel, this.rightLabel);
        this.header = element('div', 'forge-diff-header', toolbar, sidesRow);

        const node = this.widget.node;
        node.classList.add('forge-diff-editor');
        node.insertBefore(this.header, node.firstChild);
        this.toDispose.push(Disposable.create(() => {
            this.header.remove();
            node.classList.remove('forge-diff-editor');
        }));
        this.look = new DiffLook(node, this.diff);
        this.toDispose.push(this.look);
        this.installResizeHook();
        this.trackFocus();

        this.toDispose.push(this.diff.onDidUpdateDiff(() => this.handleDiffUpdated()));
        this.toDispose.push(this.diff.getModifiedEditor().onDidChangeCursorPosition(() => this.updateCounter()));
        // Theia re-applies the diffEditor.* preferences when the language changes; ours win again.
        this.toDispose.push(this.editor.onLanguageChanged(() => this.applyState()));
        this.toDispose.push(this.services.repositories.onDidChangeStatus(status => {
            if (status.repo !== this.args.repo) {
                return;
            }
            // Only HEAD moving or this file's state changing can change its hunks.
            const entry = status.changes.find(change => change.path === this.args.path);
            const key = `${status.branch.oid ?? ''}|${entry?.xy ?? ''}`;
            if (key !== this.statusKey) {
                this.statusKey = key;
                this.updateLabels();
                this.scheduleHunkRefresh(STATUS_REFRESH_DELAY);
            }
        }));
        this.toDispose.push(this.editor.document.onDidSaveModel(() => this.scheduleHunkRefresh(0)));
        this.toDispose.push(this.diff.getModifiedEditor().onDidChangeModelContent(() => this.layoutHunks()));
        const selection = this.services.commitSelection;
        if (selection) {
            this.toDispose.push(selection.onDidChange(event => {
                if (!event.file || event.file === this.absolutePath) {
                    this.hunkWidgets.forEach(hunk => hunk.update());
                }
            }));
        }
        this.toDispose.push(Disposable.create(() => {
            this.clearHunks();
            window.clearTimeout(this.hunkTimer);
            this.hideProgress();
            if (this.focused) {
                this.services.hooks.setDiffFocus(false);
            }
        }));

        this.diffComputed = this.diff.getLineChanges() !== null;
        if (this.large && !this.diffComputed) {
            this.showProgress();
        }
        this.applyState();
        this.updateLabels();
        this.updateCounter();
        this.update(args);
        this.relayout();
    }

    get absolutePath(): string {
        return joinRepoPath(this.args.repo, this.args.path);
    }

    /** New OPEN_DIFF arguments for the same editor (reopened from the Commit window, Show Diff from the gutter). */
    update(args: GitOpenDiffArgs): void {
        this.args = args;
        this.sides = resolveDiffSides(args);
        if (args.line && args.line > 0) {
            this.pendingLine = args.line;
            if (this.diffComputed) {
                this.revealPendingLine();
            }
        }
        this.scheduleHunkRefresh(0);
    }

    /** Applies the shared toolbar state to Monaco and the toolbar buttons. */
    applyState(): void {
        const state = this.services.state();
        const options: monaco.editor.IDiffEditorOptions = {
            renderSideBySide: state.sideBySide,
            // The toolbar chooses the mode: Monaco must not silently switch to inline when the editor is narrow.
            useInlineViewWhenSpaceIsLimited: false,
            ignoreTrimWhitespace: state.ignoreWhitespace,
            hideUnchangedRegions: { enabled: state.collapseUnchanged },
            // Monaco's own hunk gutter: "Revert Block" arrows between the sides / in the unified margin.
            renderGutterMenu: true,
            glyphMargin: this.sides.selectHunks ? true : undefined,
            // Large files: let the worker finish instead of giving up after 5 s.
            maxComputationTime: this.large ? 0 : undefined
        };
        this.diff.updateOptions(options);
        this.look.applyOptions();
        setPressed(this.sideBySideButton, state.sideBySide, 'aria-checked');
        setPressed(this.unifiedButton, !state.sideBySide, 'aria-checked');
        setPressed(this.whitespaceButton, state.ignoreWhitespace, 'aria-pressed');
        this.whitespaceButton.textContent = state.ignoreWhitespace ? 'Whitespace: ignore' : 'Whitespace: respect';
        this.whitespaceButton.title = 'Ignore leading and trailing whitespace changes';
        setPressed(this.collapseButton, state.collapseUnchanged, 'aria-pressed');
        this.header.classList.toggle('forge-diff-unified', !state.sideBySide);
    }

    /** F7 / Shift+F7 and the toolbar arrows: the next / previous change on the focused side. */
    navigate(direction: 1 | -1): void {
        const lineChanges = this.diff.getLineChanges() ?? [];
        const originalEditor = this.diff.getOriginalEditor();
        const useOriginal = this.services.state().sideBySide && originalEditor.hasTextFocus();
        const target = useOriginal ? originalEditor : this.diff.getModifiedEditor();
        const ranges = lineChanges.map(change => useOriginal
            ? changeRangeOf(change.originalStartLineNumber, change.originalEndLineNumber)
            : changeRangeOf(change.modifiedStartLineNumber, change.modifiedEndLineNumber));
        const index = targetChangeIndex(ranges, target.getPosition()?.lineNumber ?? 0, direction);
        if (index < 0) {
            return;
        }
        const range = ranges[index];
        target.setPosition({ lineNumber: range.start, column: 1 });
        target.revealLinesInCenterIfOutsideViewport(range.start, range.end);
        target.focus();
        this.updateCounter();
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected modifiedRanges(): ChangeRange[] | undefined {
        const lineChanges = this.diff.getLineChanges();
        return lineChanges ? lineChanges.map(change => changeRangeOf(change.modifiedStartLineNumber, change.modifiedEndLineNumber)) : undefined;
    }

    protected handleDiffUpdated(): void {
        this.diffComputed = true;
        this.hideProgress();
        this.updateCounter();
        this.revealPendingLine();
    }

    protected revealPendingLine(): void {
        const line = this.pendingLine;
        if (line === undefined) {
            return;
        }
        this.pendingLine = undefined;
        const modified = this.diff.getModifiedEditor();
        // After Monaco's own reveal of the first change, which runs on the same diff update.
        window.setTimeout(() => {
            modified.setPosition({ lineNumber: line, column: 1 });
            modified.revealLineInCenter(line);
        }, 0);
    }

    protected updateCounter(): void {
        const ranges = this.modifiedRanges();
        if (!ranges) {
            this.counter.textContent = 'Computing diff…';
            this.previousButton.disabled = this.nextButton.disabled = true;
            return;
        }
        const line = this.diff.getModifiedEditor().getPosition()?.lineNumber ?? 0;
        this.counter.textContent = changeCounterText(ranges, line);
        this.previousButton.disabled = this.nextButton.disabled = ranges.length === 0;
    }

    protected updateLabels(): void {
        const { leftRef, rightRef } = this.sides;
        const oid = leftRef === DEFAULT_LEFT_REF ? this.services.repositories.getStatus(this.args.repo)?.branch.oid : undefined;
        this.leftLabel.textContent = [revisionLabel(leftRef), oid && shortOid(oid), 'read-only'].filter(Boolean).join(' · ');
        this.rightLabel.textContent = rightRef === WORKING_COPY
            ? 'Working copy · editable'
            : `${revisionLabel(rightRef)} · read-only`;
    }

    protected showProgress(): void {
        if (this.progress) {
            return;
        }
        const label = element('div', 'forge-diff-progress-label');
        label.textContent = 'Computing diff…';
        this.progress = element('div', 'forge-diff-progress', element('div', 'forge-diff-progress-bar'), label);
        this.progress.setAttribute('role', 'progressbar');
        this.progress.setAttribute('aria-label', 'Computing diff');
        this.progress.style.top = `${this.header.offsetHeight}px`;
        this.widget.node.appendChild(this.progress);
    }

    protected hideProgress(): void {
        this.progress?.remove();
        this.progress = undefined;
    }

    // ------------------------------------------------------------------------------------------------ layout

    /**
     * The editor widget sizes Monaco to the whole widget; with the header above it, Monaco gets the rest.
     * A Lumino message hook on this widget instance, no change to EditorWidget.
     */
    protected installResizeHook(): void {
        const hook: MessageHook = (_handler, message: Message) => {
            if (message.type !== 'resize') {
                return true;
            }
            const resize = message instanceof Widget.ResizeMessage ? message : Widget.ResizeMessage.UnknownSize;
            const node = this.widget.node;
            const width = resize.width >= 0 ? resize.width : node.offsetWidth;
            const height = resize.height >= 0 ? resize.height : node.offsetHeight;
            this.editor.setSize({ width, height: Math.max(0, height - this.header.offsetHeight) });
            if (this.progress) {
                this.progress.style.top = `${this.header.offsetHeight}px`;
            }
            return false;
        };
        MessageLoop.installMessageHook(this.widget, hook);
        this.toDispose.push(Disposable.create(() => {
            MessageLoop.removeMessageHook(this.widget, hook);
            this.relayout();
        }));
    }

    protected relayout(): void {
        if (this.widget.isAttached && this.widget.isVisible) {
            MessageLoop.sendMessage(this.widget, Widget.ResizeMessage.UnknownSize);
        }
    }

    // ------------------------------------------------------------------------------------------------- focus

    protected trackFocus(): void {
        const editors = [this.diff.getOriginalEditor(), this.diff.getModifiedEditor()];
        const update = () => {
            const focused = editors.some(editor => editor.hasWidgetFocus());
            if (focused !== this.focused) {
                this.focused = focused;
                this.services.hooks.setDiffFocus(focused);
            }
        };
        for (const editor of editors) {
            this.toDispose.push(editor.onDidFocusEditorWidget(update));
            this.toDispose.push(editor.onDidBlurEditorWidget(update));
        }
        update();
    }

    // ------------------------------------------------------------------------------------------------- hunks

    protected scheduleHunkRefresh(delay: number): void {
        if (!this.sides.selectHunks || !this.services.commitSelection) {
            this.clearHunks();
            return;
        }
        window.clearTimeout(this.hunkTimer);
        this.hunkTimer = window.setTimeout(() => this.refreshHunks(), delay);
    }

    protected async refreshHunks(): Promise<void> {
        const request = ++this.hunkRequest;
        let hunks: readonly GitHunk[];
        try {
            const fileDiff = await this.services.repositories.server.getFileDiff(this.args.repo, this.args.path);
            hunks = fileDiff.binary ? [] : fileDiff.hunks;
        } catch (error) {
            console.warn('Forge: could not load the hunks of', this.args.path, error);
            return;
        }
        if (request === this.hunkRequest && !this.toDispose.disposed) {
            this.renderHunks(hunks);
        }
    }

    protected renderHunks(hunks: readonly GitHunk[]): void {
        const selection = this.services.commitSelection;
        const modified = this.diff.getModifiedEditor();
        const model = modified.getModel();
        this.clearHunks();
        if (!selection || !model) {
            return;
        }
        const byId = new Map(hunks.map(hunk => [hunk.id, hunk]));
        const anchors = layoutHunkAnchors(hunks, model.getLineCount());
        // Invisible tracked decorations keep each checkbox on its line while the working copy is edited.
        this.hunkDecorationIds = modified.deltaDecorations([], anchors.map(anchor => ({
            range: new monaco.Range(anchor.line, 1, anchor.line, 1),
            options: { description: 'forge-diff-hunk-anchor', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
        })));
        anchors.forEach((anchor, index) => {
            const hunk = byId.get(anchor.hunkId);
            if (hunk) {
                const checkbox = new HunkCheckbox(hunk, this.hunkDecorationIds[index], anchor.line, modified, selection, this.absolutePath);
                this.hunkWidgets.push(checkbox);
                modified.addGlyphMarginWidget(checkbox);
            }
        });
    }

    protected layoutHunks(): void {
        const modified = this.diff.getModifiedEditor();
        for (const hunk of this.hunkWidgets) {
            modified.layoutGlyphMarginWidget(hunk);
        }
    }

    protected clearHunks(): void {
        const modified = this.diff.getModifiedEditor();
        for (const hunk of this.hunkWidgets) {
            modified.removeGlyphMarginWidget(hunk);
        }
        this.hunkWidgets = [];
        if (this.hunkDecorationIds.length) {
            this.hunkDecorationIds = modified.deltaDecorations(this.hunkDecorationIds, []);
        }
    }
}

function setPressed(node: HTMLElement, on: boolean, attribute: 'aria-pressed' | 'aria-checked'): void {
    node.setAttribute(attribute, String(on));
    node.classList.toggle('forge-diff-on', on);
}

/** The "include in commit" checkbox of one hunk, a glyph margin widget of the working copy side. */
class HunkCheckbox implements monaco.editor.IGlyphMarginWidget {

    protected readonly node: HTMLElement;

    constructor(
        readonly hunk: GitHunk,
        protected readonly decorationId: string,
        protected readonly fallbackLine: number,
        protected readonly editor: monaco.editor.ICodeEditor,
        protected readonly selection: CommitSelection,
        protected readonly file: string
    ) {
        this.node = element('div', 'forge-diff-hunk-checkbox', element('div', 'forge-diff-hunk-box', element('span', 'codicon codicon-check')));
        this.node.setAttribute('role', 'checkbox');
        this.node.dataset.hunkId = hunk.id;
        this.node.tabIndex = 0;
        this.node.title = 'Include this change in the commit';
        this.node.setAttribute('aria-label', 'Include this change in the commit');
        // Keep Monaco's gutter handling (line selection) away from the checkbox.
        for (const type of ['pointerdown', 'mousedown']) {
            this.node.addEventListener(type, event => {
                event.stopPropagation();
                event.preventDefault();
            });
        }
        this.node.addEventListener('click', event => {
            event.stopPropagation();
            this.toggle();
        });
        this.node.addEventListener('keydown', event => {
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                this.toggle();
            }
        });
        this.update();
    }

    update(): void {
        const included = this.selection.isHunkIncluded(this.file, this.hunk.id);
        this.node.setAttribute('aria-checked', String(included));
        this.node.classList.toggle('forge-diff-hunk-included', included);
    }

    protected toggle(): void {
        this.selection.setHunkIncluded(this.file, this.hunk.id, !this.selection.isHunkIncluded(this.file, this.hunk.id));
        this.update();
    }

    getId(): string {
        return `forge.diff.hunk.${this.hunk.id}`;
    }

    getDomNode(): HTMLElement {
        return this.node;
    }

    getPosition(): monaco.editor.IGlyphMarginWidgetPosition {
        const line = this.editor.getModel()?.getDecorationRange(this.decorationId)?.startLineNumber ?? this.fallbackLine;
        return {
            // Center is the lane every line has; Left / Right exist only where decorations asked for them.
            lane: monaco.editor.GlyphMarginLane.Center,
            zIndex: 10,
            range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }
        };
    }
}
