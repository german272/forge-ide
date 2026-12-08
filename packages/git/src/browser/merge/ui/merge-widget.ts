import * as monaco from '@theia/monaco-editor-core';
import { BaseWidget, Message, Widget } from '@theia/core/lib/browser/widgets/widget';
import { Disposable } from '@theia/core/lib/common/disposable';
import type { GitMergeModel } from '../../../common/git-advanced-protocol.js';
import { fromMergeText, toMergeText } from '../../../common/merge/diff3.js';
import {
    applyLineEdit, LineEdit, MergeChunkState, MergePane, MergeSession, MergeSide, minimalReplace
} from '../../../common/merge/merge-session.js';
import type { GitMergeArgs } from '../../git-frontend-api.js';
import { button, codicon, element, listen } from '../../branches/ui/dom.js';

/** How a merge editor was left. */
export type MergeOutcome = 'applied' | 'accepted' | 'cancelled';

export interface MergeWidgetServices {
    /** Writes the merged text and marks the file resolved. */
    resolve(args: GitMergeArgs, text: string): Promise<boolean>;
    /** Accept Left / Accept Right for the whole file. */
    acceptSide(args: GitMergeArgs, side: MergeSide): Promise<boolean>;
    confirm(title: string, message: string, ok: string): Promise<boolean>;
    /** Monaco options from the user's editor preferences (font, size, line height). */
    editorOptions(): monaco.editor.IEditorOptions;
    /** Called once when the editor goes away (any way). */
    closed(args: GitMergeArgs, outcome: MergeOutcome): void;
}

type ChangeStyle = 'conflict' | 'modify' | 'insert' | 'delete';

const SIDE_LABEL: Record<MergeSide, string> = { ours: 'left', theirs: 'right' };

let nextModelId = 0;

function fileName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

/** Lines of text a Monaco change inserts. */
function lineCountOf(text: string): number {
    let count = 1;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code === 10 || code === 13 && text.charCodeAt(i + 1) !== 10) {
            count++;
        }
    }
    return count;
}

/**
 * The three-pane merge editor (an editor-area widget): yours (read-only) | result (editable, starts as the
 * base, like WebStorm) | theirs (read-only). Arrows / × in the gutters between the panes apply or ignore a
 * chunk of either side; the toolbar applies all non-conflicting changes, navigates conflicts (F7 /
 * Shift+F7), accepts a whole side, and Apply saves the result and marks the file resolved.
 * The bookkeeping is the pure MergeSession (common/merge/merge-session.ts).
 */
export class MergeWidget extends BaseWidget {

    static idOf(args: GitMergeArgs): string {
        return `forge-merge:${args.repo}:${args.path}`;
    }

    readonly session: MergeSession;
    protected readonly models: Record<MergePane, monaco.editor.ITextModel>;
    protected readonly editors: Record<MergePane, monaco.editor.IStandaloneCodeEditor>;
    protected readonly decorations: Record<MergePane, monaco.editor.IEditorDecorationsCollection>;
    protected readonly gutters: Record<MergeSide, HTMLElement>;
    protected readonly counter = element('span', 'forge-merge-counter');
    protected readonly applyLeftButton: HTMLButtonElement;
    protected readonly applyAllButton: HTMLButtonElement;
    protected readonly applyRightButton: HTMLButtonElement;
    protected readonly previousButton: HTMLButtonElement;
    protected readonly nextButton: HTMLButtonElement;
    protected readonly applyButton: HTMLButtonElement;
    protected applyingEdit = false;
    protected syncingScroll = false;
    protected busy = false;
    protected outcome: MergeOutcome | undefined;
    protected gutterFrame: number | undefined;

    constructor(readonly args: GitMergeArgs, readonly model: GitMergeModel, protected readonly services: MergeWidgetServices) {
        super();
        this.id = MergeWidget.idOf(args);
        this.title.label = `Merge: ${fileName(args.path)}`;
        this.title.caption = `Merge Revisions for ${args.path}`;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-git-merge';
        this.addClass('forge-merge');
        this.node.dataset.forgeMergePath = args.path;
        this.node.tabIndex = -1;
        this.session = new MergeSession(model);

        // Toolbar.
        this.applyLeftButton = this.toolButton('apply-left-nonconflicting', 'Apply Non-Conflicting Changes from the Left Side', 'arrow-right');
        this.applyAllButton = this.toolButton('apply-all-nonconflicting', 'Apply All Non-Conflicting Changes', 'wand', 'Apply All Non-Conflicting');
        this.applyRightButton = this.toolButton('apply-right-nonconflicting', 'Apply Non-Conflicting Changes from the Right Side', 'arrow-left');
        this.previousButton = this.toolButton('previous-conflict', 'Previous Change (Shift+F7)', 'arrow-up');
        this.nextButton = this.toolButton('next-conflict', 'Next Change (F7)', 'arrow-down');
        const acceptLeft = this.toolButton('accept-left', 'Accept the whole left side (yours)', undefined, 'Accept Left');
        const acceptRight = this.toolButton('accept-right', 'Accept the whole right side (theirs)', undefined, 'Accept Right');
        const cancel = button('theia-button secondary forge-merge-cancel', 'Cancel');
        cancel.dataset.forgeMergeAction = 'cancel';
        this.applyButton = button('theia-button forge-merge-apply', 'Apply');
        this.applyButton.dataset.forgeMergeAction = 'apply';
        this.applyButton.title = 'Save the result and mark the file as resolved';
        this.counter.setAttribute('aria-live', 'polite');
        const toolbar = element('div', 'forge-merge-toolbar');
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', 'Merge');
        toolbar.append(this.applyLeftButton, this.applyAllButton, this.applyRightButton, element('span', 'forge-merge-separator'),
            this.previousButton, this.nextButton, this.counter, element('span', 'forge-merge-spacer'),
            acceptLeft, acceptRight, element('span', 'forge-merge-separator'), cancel, this.applyButton);

        // Titles and panes.
        const titles = element('div', 'forge-merge-titles');
        titles.append(
            this.titleCell('ours', `Yours: ${model.oursLabel}`), element('span'),
            this.titleCell('result', 'Result'), element('span'),
            this.titleCell('theirs', `Theirs: ${model.theirsLabel}`));
        const panes = {} as Record<MergePane, HTMLElement>;
        for (const pane of ['ours', 'result', 'theirs'] as const) {
            panes[pane] = element('div', `forge-merge-pane forge-merge-pane-${pane}`);
            panes[pane].dataset.forgeMergePane = pane;
        }
        this.gutters = {
            ours: element('div', 'forge-merge-gutter forge-merge-gutter-ours'),
            theirs: element('div', 'forge-merge-gutter forge-merge-gutter-theirs')
        };
        const body = element('div', 'forge-merge-body');
        body.append(panes.ours, this.gutters.ours, panes.result, this.gutters.theirs, panes.theirs);
        this.node.append(toolbar, titles, body);

        // Monaco: one model per pane; the language comes from the file extension in the URI path.
        const id = nextModelId++;
        const uri = (pane: MergePane) => monaco.Uri.from({ scheme: 'forge-merge', path: `/${id}/${pane}/${args.path}` });
        const eol = model.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF;
        this.models = {
            ours: monaco.editor.createModel(model.ours ?? '', undefined, uri('ours')),
            result: monaco.editor.createModel(fromMergeText(this.session.initialResult, model.eol), undefined, uri('result')),
            theirs: monaco.editor.createModel(model.theirs ?? '', undefined, uri('theirs'))
        };
        this.models.result.setEOL(eol);
        const base: monaco.editor.IStandaloneEditorConstructionOptions = {
            ...this.services.editorOptions(),
            automaticLayout: false,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            glyphMargin: false,
            folding: false,
            contextmenu: false,
            wordWrap: 'off',
            lineNumbersMinChars: 3,
            renderValidationDecorations: 'off',
            fixedOverflowWidgets: true,
            overviewRulerLanes: 1,
            stickyScroll: { enabled: false }
        };
        this.editors = {
            ours: monaco.editor.create(panes.ours, { ...base, model: this.models.ours, readOnly: true, renderLineHighlight: 'none' }),
            result: monaco.editor.create(panes.result, { ...base, model: this.models.result }),
            theirs: monaco.editor.create(panes.theirs, { ...base, model: this.models.theirs, readOnly: true, renderLineHighlight: 'none' })
        };
        this.decorations = {
            ours: this.editors.ours.createDecorationsCollection(),
            result: this.editors.result.createDecorationsCollection(),
            theirs: this.editors.theirs.createDecorationsCollection()
        };
        for (const pane of ['ours', 'result', 'theirs'] as const) {
            this.toDispose.push(this.editors[pane].onDidScrollChange(event => {
                if (event.scrollTopChanged) {
                    this.syncScroll(pane);
                    this.scheduleGutters();
                }
            }));
        }
        this.toDispose.push(this.editors.result.onDidChangeModelContent(event => this.handleResultEdit(event)));
        this.toDispose.push(this.editors.result.onDidChangeCursorPosition(() => this.updateToolbar()));
        this.toDispose.push(Disposable.create(() => {
            window.cancelAnimationFrame(this.gutterFrame ?? 0);
            for (const pane of ['ours', 'result', 'theirs'] as const) {
                this.editors[pane].dispose();
                this.models[pane].dispose();
            }
        }));

        this.addToolAction(this.applyLeftButton, () => this.applyNonConflicting('ours'));
        this.addToolAction(this.applyAllButton, () => this.applyNonConflicting('all'));
        this.addToolAction(this.applyRightButton, () => this.applyNonConflicting('theirs'));
        this.addToolAction(this.previousButton, () => this.navigate(-1));
        this.addToolAction(this.nextButton, () => this.navigate(1));
        this.addToolAction(acceptLeft, () => this.acceptSide('ours'));
        this.addToolAction(acceptRight, () => this.acceptSide('theirs'));
        this.addToolAction(cancel, () => this.finish('cancelled'));
        this.addToolAction(this.applyButton, () => this.applyResult());
        for (const side of ['ours', 'theirs'] as const) {
            listen(this.toDispose, this.gutters[side], 'click', event => this.handleGutterClick(side, event));
        }
        // F7 / Shift+F7 inside the widget (before Monaco sees the key).
        listen(this.toDispose, this.node, 'keydown', event => {
            if (event.key === 'F7' && !event.altKey && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                event.stopPropagation();
                this.navigate(event.shiftKey ? -1 : 1);
            }
        }, true);
        this.refresh();
    }

    /** Re-applies the user's editor preferences (font family / size / line height). */
    updateEditorOptions(): void {
        const options = this.services.editorOptions();
        for (const pane of ['ours', 'result', 'theirs'] as const) {
            this.editors[pane].updateOptions(options);
        }
        this.scheduleGutters();
    }

    protected toolButton(action: string, title: string, icon?: string, label?: string): HTMLButtonElement {
        const node = button(`forge-merge-tool${label ? ' forge-merge-tool-text' : ''}`, '', title);
        if (icon) {
            node.append(codicon(icon));
        }
        if (label) {
            node.append(element('span', undefined, label));
        }
        node.setAttribute('aria-label', title);
        node.dataset.forgeMergeAction = action;
        return node;
    }

    protected addToolAction(node: HTMLElement, action: () => unknown): void {
        listen(this.toDispose, node, 'click', () => {
            Promise.resolve(action()).catch(error => console.error('Forge merge:', error));
        });
    }

    protected titleCell(pane: MergePane, text: string): HTMLElement {
        const node = element('span', `forge-merge-title forge-merge-title-${pane}`, text);
        node.title = text;
        return node;
    }

    // -----------------------------------------------------------------------------------------------------
    // Widget lifecycle

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.editors.result.focus();
    }

    protected override onResize(msg: Widget.ResizeMessage): void {
        super.onResize(msg);
        this.layoutEditors();
    }

    protected override onAfterShow(msg: Message): void {
        super.onAfterShow(msg);
        this.layoutEditors();
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.layoutEditors();
        // Start at the first change.
        window.requestAnimationFrame(() => {
            if (!this.isDisposed && this.editors.result.getPosition()?.lineNumber === 1) {
                this.navigate(1, -1);
            }
        });
    }

    override dispose(): void {
        if (this.isDisposed) {
            return;
        }
        const outcome = this.outcome ?? 'cancelled';
        this.outcome = outcome;
        super.dispose();
        this.services.closed(this.args, outcome);
    }

    protected layoutEditors(): void {
        if (!this.isAttached || !this.isVisible) {
            return;
        }
        for (const pane of ['ours', 'result', 'theirs'] as const) {
            this.editors[pane].layout();
        }
        this.scheduleGutters();
    }

    protected finish(outcome: MergeOutcome): void {
        this.outcome = outcome;
        this.close();
    }

    // -----------------------------------------------------------------------------------------------------
    // Actions

    protected apply(index: number, side: MergeSide): void {
        const edit = this.session.apply(index, side);
        if (edit) {
            this.performEdits([edit]);
        }
        this.refresh();
    }

    protected ignore(index: number, side: MergeSide): void {
        if (this.session.ignore(index, side)) {
            this.refresh();
        }
    }

    protected applyNonConflicting(which: MergeSide | 'all'): void {
        this.performEdits(this.session.applyNonConflicting(which));
        this.refresh();
    }

    protected async acceptSide(side: MergeSide): Promise<void> {
        if (this.busy) {
            return;
        }
        this.busy = true;
        try {
            if (await this.services.acceptSide(this.args, side)) {
                this.finish('accepted');
            }
        } finally {
            this.busy = false;
        }
    }

    protected async applyResult(): Promise<void> {
        if (this.busy) {
            return;
        }
        const left = this.session.unresolvedCount;
        if (left > 0) {
            const conflicts = this.session.conflictsLeft;
            const what = conflicts > 0
                ? `${conflicts === 1 ? '1 conflict is' : `${conflicts} conflicts are`} not resolved`
                : `${left === 1 ? '1 change is' : `${left} changes are`} neither applied nor ignored`;
            if (!await this.services.confirm('Apply Merge Result', `${what}. Save the result and mark ${fileName(this.args.path)} as resolved?`, 'Apply')) {
                return;
            }
        }
        this.busy = true;
        this.applyButton.disabled = true;
        try {
            if (await this.services.resolve(this.args, this.models.result.getValue())) {
                this.finish('applied');
            }
        } finally {
            this.busy = false;
            if (!this.isDisposed) {
                this.applyButton.disabled = false;
            }
        }
    }

    /** F7 / Shift+F7: the next / previous unresolved change from the result cursor (or from a line, 0-based). */
    navigate(direction: 1 | -1, fromLine?: number): void {
        const line = fromLine ?? (this.editors.result.getPosition()?.lineNumber ?? 1) - 1;
        const index = this.session.findNext(line, direction);
        if (index === undefined) {
            return;
        }
        const chunk = this.session.chunks[index];
        const target = Math.min(chunk.result.start + 1, this.models.result.getLineCount());
        this.editors.result.setPosition({ lineNumber: target, column: 1 });
        this.editors.result.revealLineInCenter(target, monaco.editor.ScrollType.Smooth);
        this.updateToolbar();
    }

    /** Performs session edits on the result model as one undo step; they are not reported back as user edits. */
    protected performEdits(edits: readonly LineEdit[]): void {
        if (edits.length === 0) {
            return;
        }
        const model = this.models.result;
        const eol = model.getEOL();
        let text = toMergeText(model.getValue());
        this.applyingEdit = true;
        try {
            this.editors.result.pushUndoStop();
            for (const edit of edits) {
                const before = fromMergeText(text, eol);
                text = applyLineEdit(text, edit);
                const replace = minimalReplace(before, fromMergeText(text, eol));
                const start = model.getPositionAt(replace.start);
                const end = model.getPositionAt(replace.end);
                this.editors.result.executeEdits('forge-merge', [{
                    range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
                    text: replace.text,
                    forceMoveMarkers: true
                }]);
            }
            this.editors.result.pushUndoStop();
        } finally {
            this.applyingEdit = false;
        }
    }

    protected handleResultEdit(event: monaco.editor.IModelContentChangedEvent): void {
        if (this.applyingEdit) {
            return;
        }
        // Changes come last-first, so each one's coordinates are those of the text before the event.
        for (const change of event.changes) {
            this.session.onResultEdit(change.range.startLineNumber - 1, change.range.endLineNumber - 1, lineCountOf(change.text));
        }
        this.refresh();
    }

    // -----------------------------------------------------------------------------------------------------
    // Rendering: decorations, gutters, toolbar

    protected refresh(): void {
        this.updateDecorations();
        this.updateToolbar();
        this.scheduleGutters();
    }

    protected styleOf(chunk: MergeChunkState, side: MergeSide): ChangeStyle {
        if (chunk.kind === 'conflict') {
            return 'conflict';
        }
        const range = side === 'ours' ? chunk.ours : chunk.theirs;
        if (chunk.base.end === chunk.base.start) {
            return 'insert';
        }
        return range.end === range.start ? 'delete' : 'modify';
    }

    protected chunkDecoration(model: monaco.editor.ITextModel, start: number, end: number, style: ChangeStyle, resolved: boolean): monaco.editor.IModelDeltaDecoration {
        const lineCount = model.getLineCount();
        const state = resolved ? ' forge-merge-resolved' : '';
        if (end > start) {
            return {
                range: new monaco.Range(start + 1, 1, Math.min(end, lineCount), 1),
                options: {
                    isWholeLine: true,
                    className: `forge-merge-chunk forge-merge-chunk-${style}${state}`,
                    linesDecorationsClassName: `forge-merge-stripe forge-merge-stripe-${style}${state}`,
                    overviewRuler: resolved ? null : { color: this.rulerColor(style), position: monaco.editor.OverviewRulerLane.Full }
                }
            };
        }
        // An empty range (lines inserted on another side / deleted here): a line between the lines.
        const after = start >= lineCount;
        const line = after ? lineCount : start + 1;
        return {
            range: new monaco.Range(line, 1, line, 1),
            options: {
                isWholeLine: true,
                className: `forge-merge-marker forge-merge-marker-${style} forge-merge-marker-${after ? 'after' : 'before'}${state}`,
                overviewRuler: resolved ? null : { color: this.rulerColor(style), position: monaco.editor.OverviewRulerLane.Full }
            }
        };
    }

    protected rulerColor(style: ChangeStyle): string {
        const token = style === 'conflict' ? '--forge-error' : style === 'insert' ? '--forge-success' : style === 'delete' ? '--forge-text-muted' : '--forge-info';
        return getComputedStyle(this.node).getPropertyValue(token).trim() || 'transparent';
    }

    protected updateDecorations(): void {
        const decorations: Record<MergePane, monaco.editor.IModelDeltaDecoration[]> = { ours: [], result: [], theirs: [] };
        for (const chunk of this.session.chunks) {
            if (chunk.kind === 'unchanged') {
                continue;
            }
            const resolved = this.session.isResolved(chunk);
            for (const side of ['ours', 'theirs'] as const) {
                if (!this.session.isRelevant(chunk, side)) {
                    continue;
                }
                const range = side === 'ours' ? chunk.ours : chunk.theirs;
                const done = this.session.stateOf(chunk, side) !== 'pending' || resolved && chunk.kind !== 'conflict';
                decorations[side].push(this.chunkDecoration(this.models[side], range.start, range.end, this.styleOf(chunk, side), done));
            }
            const side: MergeSide = chunk.kind === 'theirs' ? 'theirs' : 'ours';
            decorations.result.push(this.chunkDecoration(this.models.result, chunk.result.start, chunk.result.end, this.styleOf(chunk, side), resolved));
        }
        for (const pane of ['ours', 'result', 'theirs'] as const) {
            this.decorations[pane].set(decorations[pane]);
        }
    }

    protected updateToolbar(): void {
        const conflicts = this.session.conflictsLeft;
        const changes = this.session.changesLeft;
        this.counter.textContent = conflicts > 0
            ? `${conflicts === 1 ? '1 conflict' : `${conflicts} conflicts`} left`
            : changes > 0 ? 'All conflicts resolved' : 'All changes processed';
        this.counter.dataset.conflictsLeft = String(conflicts);
        this.counter.dataset.changesLeft = String(changes);
        this.counter.classList.toggle('forge-merge-counter-done', conflicts === 0);
        this.applyLeftButton.disabled = this.session.countNonConflicting('ours') === 0;
        this.applyRightButton.disabled = this.session.countNonConflicting('theirs') === 0;
        this.applyAllButton.disabled = this.session.countNonConflicting('all') === 0;
        const hasUnresolved = this.session.unresolvedCount > 0;
        this.previousButton.disabled = !hasUnresolved;
        this.nextButton.disabled = !hasUnresolved;
    }

    protected scheduleGutters(): void {
        if (this.gutterFrame !== undefined) {
            return;
        }
        this.gutterFrame = window.requestAnimationFrame(() => {
            this.gutterFrame = undefined;
            if (!this.isDisposed) {
                this.renderGutter('ours');
                this.renderGutter('theirs');
            }
        });
    }

    /** Bands and the apply / ignore buttons of the visible chunks of one side, aligned with that side's editor. */
    protected renderGutter(side: MergeSide): void {
        const gutter = this.gutters[side];
        const editor = this.editors[side];
        const height = gutter.clientHeight;
        const scrollTop = editor.getScrollTop();
        const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
        const lineCount = this.models[side].getLineCount();
        // Top of a 0-based line; past the last line = the bottom of the last line.
        const top = (line: number) => editor.getTopForLineNumber(Math.min(line + 1, lineCount)) + (line + 1 > lineCount ? lineHeight : 0) - scrollTop;
        const nodes: HTMLElement[] = [];
        for (const chunk of this.session.chunks) {
            if (!this.session.isRelevant(chunk, side)) {
                continue;
            }
            const range = side === 'ours' ? chunk.ours : chunk.theirs;
            const y = top(range.start);
            const bottom = range.end > range.start ? top(range.end - 1) + lineHeight : y;
            if (bottom < -lineHeight || y > height + lineHeight) {
                continue;
            }
            const style = this.styleOf(chunk, side);
            const pending = this.session.stateOf(chunk, side) === 'pending';
            const band = element('div', `forge-merge-band forge-merge-band-${style}${pending ? '' : ' forge-merge-resolved'}`);
            band.style.top = `${Math.round(y)}px`;
            band.style.height = `${Math.max(2, Math.round(bottom - y))}px`;
            nodes.push(band);
            if (!this.session.canApply(chunk, side)) {
                continue;
            }
            const actions = element('div', 'forge-merge-actions');
            actions.style.top = `${Math.round(y)}px`;
            actions.dataset.chunk = String(chunk.index);
            const append = this.session.isAppend(chunk, side);
            const arrow = side === 'ours' ? 'arrow-right' : 'arrow-left';
            const applyTitle = append ? `Append the ${SIDE_LABEL[side]} side after the applied one` : `Apply the change from the ${SIDE_LABEL[side]} side`;
            const apply = button(`forge-merge-action forge-merge-action-apply${append ? ' forge-merge-action-append' : ''}`, '', applyTitle);
            apply.append(codicon(append ? 'diff-insert' : arrow));
            apply.setAttribute('aria-label', applyTitle);
            apply.dataset.forgeMergeApply = side;
            apply.dataset.chunk = String(chunk.index);
            apply.dataset.chunkKind = chunk.kind;
            const ignoreTitle = `Ignore the change from the ${SIDE_LABEL[side]} side`;
            const ignore = button('forge-merge-action forge-merge-action-ignore', '', ignoreTitle);
            ignore.append(codicon('close'));
            ignore.setAttribute('aria-label', ignoreTitle);
            ignore.dataset.forgeMergeIgnore = side;
            ignore.dataset.chunk = String(chunk.index);
            ignore.dataset.chunkKind = chunk.kind;
            // Buttons sit next to the pane they act from: left side's apply next to the result.
            if (side === 'ours') {
                actions.append(ignore, apply);
            } else {
                actions.append(apply, ignore);
            }
            nodes.push(actions);
        }
        gutter.replaceChildren(...nodes);
    }

    protected handleGutterClick(side: MergeSide, event: MouseEvent): void {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.forge-merge-action') : null;
        const index = target ? Number(target.dataset.chunk) : NaN;
        if (!target || !Number.isInteger(index)) {
            return;
        }
        event.preventDefault();
        if (target.dataset.forgeMergeApply) {
            this.apply(index, side);
        } else if (target.dataset.forgeMergeIgnore) {
            this.ignore(index, side);
        }
        this.editors.result.focus();
    }

    /** Keeps the other panes aligned with the scrolled one, through the chunk mapping. */
    protected syncScroll(source: MergePane): void {
        if (this.syncingScroll) {
            return;
        }
        const editor = this.editors[source];
        const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
        // Same line height everywhere and no wrapping / folding: the scroll position is a fractional line.
        const line = editor.getScrollTop() / lineHeight;
        this.syncingScroll = true;
        try {
            for (const pane of ['ours', 'result', 'theirs'] as const) {
                if (pane !== source) {
                    const target = this.editors[pane];
                    target.setScrollTop(this.session.mapLine(source, pane, line) * target.getOption(monaco.editor.EditorOption.lineHeight),
                        monaco.editor.ScrollType.Immediate);
                }
            }
        } finally {
            this.syncingScroll = false;
        }
    }
}
