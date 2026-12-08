import * as monaco from '@theia/monaco-editor-core';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitLineChange } from '../../../common/git-protocol.js';
import { describeChange, peekAfterLine } from '../logic/gutter-ranges.js';
import { button, element } from './dom.js';

export interface GutterPeekActions {
    rollback(): void;
    navigate(direction: 1 | -1): void;
    showDiff(): void;
    close(): void;
}

/** At most this many old lines are visible without scrolling the peek. */
const MAX_VISIBLE_LINES = 12;
/** At most this many old lines are put into the DOM (a rollback of a huge block still restores all). */
const MAX_RENDERED_LINES = 1000;

let peekCounter = 0;

/**
 * The inline peek under a change of the gutter (like VS Code's dirty diff peek): a view zone makes room
 * below the change, an overlay widget on top of it shows the HEAD lines and the buttons Rollback,
 * Previous / Next change, Show Diff and Close (Esc).
 */
export class GutterPeek implements Disposable {

    index = -1;
    change: GitLineChange | undefined;

    protected readonly toDispose = new DisposableCollection();
    protected readonly node: HTMLElement;
    protected readonly title: HTMLElement;
    protected readonly position: HTMLElement;
    protected readonly body: HTMLElement;
    protected readonly rollbackButton: HTMLButtonElement;
    protected readonly zoneNode = document.createElement('div');
    protected readonly overlay: monaco.editor.IOverlayWidget;
    protected zoneId: string | undefined;
    protected overlayAdded = false;

    constructor(protected readonly control: monaco.editor.ICodeEditor, protected readonly actions: GutterPeekActions) {
        const id = `forge.gutter.peek.${++peekCounter}`;
        this.title = element('span', 'forge-gutter-peek-title');
        this.position = element('span', 'forge-gutter-peek-position');
        this.rollbackButton = button('forge-gutter-peek-button forge-gutter-rollback', '', () => this.actions.rollback());
        this.rollbackButton.append(element('span', 'codicon codicon-discard'), document.createTextNode('Rollback'));
        this.rollbackButton.title = 'Put the HEAD lines back (Ctrl+Z undoes it)';
        const previous = iconButton('forge-gutter-prev', 'codicon-arrow-up', 'Previous change', () => this.actions.navigate(-1));
        const next = iconButton('forge-gutter-next', 'codicon-arrow-down', 'Next change', () => this.actions.navigate(1));
        const showDiff = button('forge-gutter-peek-button forge-gutter-show-diff', 'Show Diff', () => this.actions.showDiff());
        const close = iconButton('forge-gutter-close', 'codicon-close', 'Close (Esc)', () => this.actions.close());
        const header = element('div', 'forge-gutter-peek-header',
            this.title, this.position, element('div', 'forge-gutter-peek-spacer'),
            this.rollbackButton, previous, next, showDiff, close);
        this.body = element('div', 'forge-gutter-peek-body');
        this.node = element('div', 'forge-gutter-peek', header, this.body);
        this.node.setAttribute('role', 'region');
        this.node.setAttribute('aria-label', 'Change from HEAD');
        this.node.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                this.actions.close();
            }
        });
        // Clicks inside the peek must not move the editor's cursor or start a selection.
        for (const type of ['pointerdown', 'mousedown']) {
            this.node.addEventListener(type, event => event.stopPropagation());
        }
        this.overlay = { getId: () => id, getDomNode: () => this.node, getPosition: () => null };
        this.toDispose.push(this.control.onDidLayoutChange(() => this.layoutWidth()));
        this.toDispose.push(Disposable.create(() => this.hide()));
    }

    get isVisible(): boolean {
        return this.zoneId !== undefined;
    }

    show(change: GitLineChange, index: number, total: number): void {
        const model = this.control.getModel();
        if (!model) {
            return;
        }
        this.change = change;
        this.index = index;
        this.title.textContent = describeChange(change);
        this.position.textContent = total > 1 ? `HEAD · ${index + 1} of ${total}` : 'HEAD';
        this.rollbackButton.disabled = this.control.getOption(monaco.editor.EditorOption.readOnly);
        this.renderBody(change);

        if (!this.overlayAdded) {
            this.control.addOverlayWidget(this.overlay);
            this.overlayAdded = true;
        }
        this.layoutWidth();
        const lineHeight = this.control.getOption(monaco.editor.EditorOption.lineHeight);
        this.body.style.maxHeight = `${MAX_VISIBLE_LINES * lineHeight}px`;
        // Measure the natural height (the previous zone fixed it).
        this.node.style.height = '';
        const height = Math.max(this.node.offsetHeight, lineHeight * 2);
        const afterLineNumber = peekAfterLine(change, model.getLineCount());
        this.control.changeViewZones(accessor => {
            if (this.zoneId !== undefined) {
                accessor.removeZone(this.zoneId);
            }
            this.zoneId = accessor.addZone({
                afterLineNumber,
                heightInPx: height,
                domNode: this.zoneNode,
                onDomNodeTop: top => {
                    this.node.style.top = `${top}px`;
                },
                onComputedHeight: computed => {
                    this.node.style.height = `${computed}px`;
                }
            });
        });
        const firstLine = Math.max(1, change.kind === 'deleted' ? afterLineNumber : change.startLine);
        this.control.revealLinesInCenterIfOutsideViewport(firstLine, Math.max(firstLine, afterLineNumber) + Math.ceil(height / lineHeight));
    }

    hide(): void {
        if (this.zoneId !== undefined) {
            const zoneId = this.zoneId;
            this.control.changeViewZones(accessor => accessor.removeZone(zoneId));
            this.zoneId = undefined;
        }
        if (this.overlayAdded) {
            this.control.removeOverlayWidget(this.overlay);
            this.overlayAdded = false;
        }
        this.change = undefined;
        this.index = -1;
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected renderBody(change: GitLineChange): void {
        const fontInfo = this.control.getOption(monaco.editor.EditorOption.fontInfo);
        this.body.style.fontFamily = fontInfo.fontFamily;
        this.body.style.fontSize = `${fontInfo.fontSize}px`;
        this.body.style.lineHeight = `${fontInfo.lineHeight}px`;
        const lines: HTMLElement[] = [];
        if (change.baseText.length === 0) {
            const empty = element('div', 'forge-gutter-peek-empty');
            empty.textContent = 'Added lines: HEAD has nothing here. Rollback removes them.';
            lines.push(empty);
        } else {
            for (const text of change.baseText.slice(0, MAX_RENDERED_LINES)) {
                const line = element('div', 'forge-gutter-peek-line');
                line.textContent = text || ' ';
                lines.push(line);
            }
            if (change.baseText.length > MAX_RENDERED_LINES) {
                const more = element('div', 'forge-gutter-peek-empty');
                more.textContent = `… ${change.baseText.length - MAX_RENDERED_LINES} more lines`;
                lines.push(more);
            }
        }
        this.body.replaceChildren(...lines);
        this.body.scrollTop = 0;
    }

    protected layoutWidth(): void {
        const layout = this.control.getLayoutInfo();
        this.node.style.width = `${Math.max(0, layout.width - layout.minimap.minimapWidth - layout.verticalScrollbarWidth)}px`;
    }
}

function iconButton(className: string, icon: string, label: string, onClick: () => void): HTMLButtonElement {
    const node = button(`forge-gutter-peek-button forge-gutter-peek-icon ${className}`, '', onClick);
    node.append(element('span', `codicon ${icon}`));
    node.title = label;
    node.setAttribute('aria-label', label);
    return node;
}
