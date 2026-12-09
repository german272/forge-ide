import * as monaco from '@theia/monaco-editor-core';
import { MenuId, MenuRegistry } from '@theia/monaco-editor-core/esm/vs/platform/actions/common/actions.js';
import { CommandsRegistry } from '@theia/monaco-editor-core/esm/vs/platform/commands/common/commands.js';
import { ContextKeyExpr } from '@theia/monaco-editor-core/esm/vs/platform/contextkey/common/contextkey.js';
import { EditorContextKeys } from '@theia/monaco-editor-core/esm/vs/editor/common/editorContextKeys.js';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { LineChangeLike, LookDecoration, lookDecorations, ribbonPath, ribbons, SideGeometry } from '../logic/diff-look.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RIBBON_SPACER_COMMAND = 'forge.diff.ribbonSpacer';

let spacerRegistered = false;

/**
 * Monaco opens the gap between the two sides (its hunk gutter) only when the hunk toolbar has an action;
 * read-only diffs have none (Revert Block needs a writable right side). A hidden no-op action keeps the gap
 * there for the ribbons; diff.css hides its button.
 */
function registerRibbonSpacer(): void {
    if (spacerRegistered) {
        return;
    }
    spacerRegistered = true;
    CommandsRegistry.registerCommand(RIBBON_SPACER_COMMAND, () => undefined);
    MenuRegistry.appendMenuItem(MenuId.DiffEditorHunkToolbar, {
        command: { id: RIBBON_SPACER_COMMAND, title: '', icon: { id: 'blank' } },
        when: ContextKeyExpr.and(EditorContextKeys.diffEditorModifiedWritable.toNegated(), EditorContextKeys.diffEditorInlineMode.toNegated()),
        group: 'primary',
        order: 100
    });
}

function decorationOf(decoration: LookDecoration): monaco.editor.IModelDeltaDecoration {
    const range = new monaco.Range(decoration.startLine, decoration.startColumn, decoration.endLine, decoration.endColumn);
    if (decoration.word) {
        return { range, options: { className: 'forge-diff-word' } };
    }
    return {
        range,
        options: {
            isWholeLine: true,
            className: `forge-diff-line forge-diff-${decoration.kind}`,
            marginClassName: `forge-diff-margin forge-diff-${decoration.kind}`
        }
    };
}

function geometryOf(editor: monaco.editor.ICodeEditor): SideGeometry {
    const scrollTop = editor.getScrollTop();
    return {
        top: line => editor.getTopForLineNumber(line) - scrollTop,
        bottom: line => editor.getBottomForLineNumber(line) - scrollTop
    };
}

/**
 * The WebStorm look of one Monaco diff editor (git diffs, Compare With, Local History, shelves): blue
 * changed blocks with brighter changed words, green added and grey deleted blocks, and in side-by-side
 * mode curved ribbons joining each block across the gap. Monaco's own diff colours, +/- signs and hatched
 * filler are turned off inside `.forge-diff-look` (diff.css).
 */
export class DiffLook implements Disposable {

    protected readonly toDispose = new DisposableCollection();
    protected readonly original: monaco.editor.IEditorDecorationsCollection;
    protected readonly modified: monaco.editor.IEditorDecorationsCollection;
    protected readonly svg: SVGSVGElement;
    protected changes: readonly LineChangeLike[] = [];
    protected frame: number | undefined;

    constructor(protected readonly host: HTMLElement, protected readonly diff: monaco.editor.IStandaloneDiffEditor) {
        registerRibbonSpacer();
        host.classList.add('forge-diff-look');
        this.original = diff.getOriginalEditor().createDecorationsCollection();
        this.modified = diff.getModifiedEditor().createDecorationsCollection();
        this.svg = document.createElementNS(SVG_NS, 'svg');
        this.svg.classList.add('forge-diff-ribbons');
        this.svg.setAttribute('aria-hidden', 'true');
        this.toDispose.push(Disposable.create(() => {
            window.cancelAnimationFrame(this.frame ?? 0);
            this.svg.remove();
            this.original.clear();
            this.modified.clear();
            host.classList.remove('forge-diff-look');
        }));
        this.applyOptions();
        this.toDispose.push(diff.onDidUpdateDiff(() => this.update()));
        for (const editor of [diff.getOriginalEditor(), diff.getModifiedEditor()]) {
            this.toDispose.push(editor.onDidScrollChange(() => this.scheduleRibbons()));
            this.toDispose.push(editor.onDidLayoutChange(() => this.scheduleRibbons()));
            this.toDispose.push(editor.onDidContentSizeChange(() => this.scheduleRibbons()));
        }
        this.update();
    }

    /** Again after Theia re-applies the diffEditor.* preferences (language change). */
    applyOptions(): void {
        this.diff.updateOptions({ renderIndicators: false });
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected update(): void {
        this.changes = this.diff.getLineChanges() ?? [];
        const decorations = lookDecorations(this.changes);
        this.original.set(decorations.original.map(decorationOf));
        this.modified.set(decorations.modified.map(decorationOf));
        this.scheduleRibbons();
    }

    protected scheduleRibbons(): void {
        if (this.frame === undefined) {
            this.frame = window.requestAnimationFrame(() => {
                this.frame = undefined;
                this.renderRibbons();
            });
        }
    }

    protected renderRibbons(): void {
        const root = this.diff.getContainerDomNode().querySelector<HTMLElement>('.monaco-diff-editor');
        const originalSide = root?.querySelector<HTMLElement>(':scope > .editor.original');
        const modifiedSide = root?.querySelector<HTMLElement>(':scope > .editor.modified');
        if (!root || !originalSide || !modifiedSide) {
            return;
        }
        const left = originalSide.offsetLeft + originalSide.offsetWidth;
        const width = modifiedSide.offsetLeft - left;
        const sideBySide = root.classList.contains('side-by-side') && width > 2;
        if (!sideBySide) {
            this.svg.replaceChildren();
            return;
        }
        if (this.svg.parentElement !== root) {
            // First child: under Monaco's gutter buttons (» Revert Block) and the sash.
            root.insertBefore(this.svg, root.firstChild);
        }
        const height = root.clientHeight;
        this.svg.style.left = `${left}px`;
        this.svg.setAttribute('width', String(width));
        this.svg.setAttribute('height', String(height));
        this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        const items = ribbons(this.changes, geometryOf(this.diff.getOriginalEditor()), geometryOf(this.diff.getModifiedEditor()), height);
        this.svg.replaceChildren(...items.map(ribbon => {
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('class', `forge-diff-ribbon forge-diff-${ribbon.kind}`);
            path.setAttribute('d', ribbonPath(ribbon, width));
            return path;
        }));
    }
}
