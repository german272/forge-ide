import { MatchRange } from '../common/speed-search.js';
import { RowRange, scrollTopToReveal, visibleRange } from '../common/virtual-range.js';

/** Everything the view needs to paint one row. */
export interface RowView {
    readonly path: string;
    readonly label: string;
    readonly depth: number;
    readonly isDir: boolean;
    readonly expanded: boolean;
    readonly selected: boolean;
    readonly focused: boolean;
    readonly iconClass: string;
    /** CSS suffix of the git colour group, if any. */
    readonly gitColor: string | undefined;
    readonly matches: readonly MatchRange[] | undefined;
    readonly dropTarget: boolean;
}

export interface VirtualTreeViewDelegate {
    rowCount(): number;
    rowView(index: number): RowView;
}

const OVERSCAN = 8;
const DEFAULT_ROW_HEIGHT = 24;

interface RenderedRow {
    readonly element: HTMLElement;
    readonly twistie: HTMLElement;
    readonly icon: HTMLElement;
    readonly label: HTMLElement;
    signature: string;
    labelSignature: string;
    top: number;
    index: number;
}

function signatureOf(row: RowView): string {
    return `${row.path}\u0000${row.depth}\u0000${row.isDir ? 1 : 0}${row.expanded ? 1 : 0}${row.selected ? 1 : 0}${row.focused ? 1 : 0}`
        + `${row.dropTarget ? 1 : 0}\u0000${row.iconClass}\u0000${row.gitColor ?? ''}`;
}

function labelSignatureOf(row: RowView): string {
    return row.matches && row.matches.length > 0
        ? `${row.label}\u0000${row.matches.map(range => `${range.start}-${range.end}`).join(',')}`
        : row.label;
}

/**
 * Own virtualization: a scroller with a spacer as tall as all rows, and absolutely positioned row
 * elements for the visible window only (plus a small overscan). Row elements are pooled and only
 * the attributes that changed are written, so scrolling and expanding touch a few dozen nodes no
 * matter how many rows the tree has.
 */
export class VirtualTreeView {

    readonly spacer: HTMLElement;
    protected readonly rendered = new Map<string, RenderedRow>();
    protected readonly pool: RenderedRow[] = [];
    protected rowHeightPx = DEFAULT_ROW_HEIGHT;
    protected lastRange: RowRange = { start: 0, end: 0 };

    constructor(readonly scroller: HTMLElement, protected readonly delegate: VirtualTreeViewDelegate) {
        this.spacer = document.createElement('div');
        this.spacer.className = 'forge-tree-spacer';
        scroller.appendChild(this.spacer);
    }

    get rowHeight(): number {
        return this.rowHeightPx;
    }

    /** Reads `--forge-row-height` (24px, 20px in compact mode); call when attached or the theme changes. */
    measureRowHeight(): void {
        const value = parseFloat(getComputedStyle(this.scroller).getPropertyValue('--forge-row-height'));
        this.rowHeightPx = Number.isFinite(value) && value > 0 ? value : DEFAULT_ROW_HEIGHT;
    }

    /** Index of the row an event target belongs to, or -1. */
    indexAt(target: EventTarget | null): number {
        if (!(target instanceof Element)) {
            return -1;
        }
        const element = target.closest<HTMLElement>('.forge-tree-row');
        if (!element || !this.scroller.contains(element)) {
            return -1;
        }
        const index = Number(element.dataset.index);
        return Number.isInteger(index) ? index : -1;
    }

    /** Index of the row at a client y coordinate (also between rendered rows), or -1 below the last row. */
    indexAtClientY(clientY: number): number {
        const rect = this.spacer.getBoundingClientRect();
        const index = Math.floor((clientY - rect.top) / this.rowHeightPx);
        return index >= 0 && index < this.delegate.rowCount() ? index : -1;
    }

    elementOf(path: string): HTMLElement | undefined {
        return this.rendered.get(path)?.element;
    }

    /** Scrolls the row into view; `center` puts it in the middle when it was off-screen. */
    reveal(index: number, center = false): void {
        const top = scrollTopToReveal(index, this.scroller.scrollTop, this.scroller.clientHeight, this.rowHeightPx, center);
        if (top !== undefined) {
            this.scroller.scrollTop = top;
        }
    }

    /** Rows that fit in the viewport (for PageUp / PageDown). */
    pageSize(): number {
        return Math.max(1, Math.floor(this.scroller.clientHeight / this.rowHeightPx) - 1);
    }

    /** Forces every visible row to be rewritten on the next render (icons or colours changed). */
    invalidate(): void {
        for (const row of this.rendered.values()) {
            row.signature = '';
            row.labelSignature = '';
        }
    }

    render(): void {
        const total = this.delegate.rowCount();
        const height = `${total * this.rowHeightPx}px`;
        if (this.spacer.style.height !== height) {
            this.spacer.style.height = height;
        }
        const range = visibleRange(this.scroller.scrollTop, this.scroller.clientHeight || this.rowHeightPx * 40, this.rowHeightPx, total, OVERSCAN);
        this.lastRange = range;
        const views: RowView[] = [];
        const wanted = new Set<string>();
        for (let index = range.start; index < range.end; index++) {
            const view = this.delegate.rowView(index);
            views.push(view);
            wanted.add(view.path);
        }
        // Recycle rows that left the window.
        for (const [path, row] of this.rendered) {
            if (!wanted.has(path)) {
                // Detached, so stale data-path/role never match a query while pooled.
                this.rendered.delete(path);
                row.element.remove();
                this.pool.push(row);
            }
        }
        for (let offset = 0; offset < views.length; offset++) {
            const view = views[offset];
            const index = range.start + offset;
            let row = this.rendered.get(view.path);
            if (!row) {
                row = this.pool.pop() ?? this.createRow();
                row.signature = '';
                row.labelSignature = '';
                if (!row.element.parentElement) {
                    this.spacer.appendChild(row.element);
                }
                this.rendered.set(view.path, row);
            }
            this.updateRow(row, view, index);
        }
    }

    protected createRow(): RenderedRow {
        const element = document.createElement('div');
        element.className = 'forge-tree-row';
        element.setAttribute('role', 'treeitem');
        element.draggable = true;
        const twistie = document.createElement('span');
        const icon = document.createElement('span');
        const label = document.createElement('span');
        label.className = 'forge-tree-label';
        element.append(twistie, icon, label);
        return { element, twistie, icon, label, signature: '', labelSignature: '', top: -1, index: -1 };
    }

    protected updateRow(row: RenderedRow, view: RowView, index: number): void {
        const element = row.element;
        if (row.index !== index) {
            row.index = index;
            element.dataset.index = String(index);
        }
        const top = index * this.rowHeightPx;
        if (row.top !== top) {
            row.top = top;
            element.style.transform = `translateY(${top}px)`;
        }
        const signature = signatureOf(view);
        if (row.signature !== signature) {
            row.signature = signature;
            element.dataset.path = view.path;
            element.setAttribute('aria-level', String(view.depth + 1));
            element.setAttribute('aria-selected', String(view.selected));
            if (view.isDir) {
                element.setAttribute('aria-expanded', String(view.expanded));
            } else {
                element.removeAttribute('aria-expanded');
            }
            element.style.setProperty('--forge-tree-depth', String(view.depth));
            let className = 'forge-tree-row';
            if (view.isDir) {
                className += ' forge-tree-folder';
            }
            if (view.selected) {
                className += ' forge-tree-selected';
            }
            if (view.focused) {
                className += ' forge-tree-focused';
            }
            if (view.dropTarget) {
                className += ' forge-tree-drop-target';
            }
            if (view.gitColor) {
                className += ` forge-tree-git-${view.gitColor}`;
            }
            element.className = className;
            row.twistie.className = view.isDir
                ? `forge-tree-twistie forge-icon forge-icon-chevron-right${view.expanded ? ' forge-tree-twistie-expanded' : ''}`
                : 'forge-tree-twistie forge-tree-twistie-none';
            row.icon.className = `forge-tree-file-icon ${view.iconClass}`;
        }
        const labelSignature = labelSignatureOf(view);
        if (row.labelSignature !== labelSignature) {
            row.labelSignature = labelSignature;
            this.renderLabel(row.label, view);
        }
    }

    protected renderLabel(target: HTMLElement, view: RowView): void {
        const matches = view.matches;
        if (!matches || matches.length === 0) {
            target.textContent = view.label;
            return;
        }
        target.textContent = '';
        let position = 0;
        for (const range of matches) {
            if (range.start > position) {
                target.appendChild(document.createTextNode(view.label.substring(position, range.start)));
            }
            const mark = document.createElement('mark');
            mark.className = 'forge-tree-match';
            mark.textContent = view.label.substring(range.start, range.end);
            target.appendChild(mark);
            position = range.end;
        }
        if (position < view.label.length) {
            target.appendChild(document.createTextNode(view.label.substring(position)));
        }
    }

    /** Number of row elements currently in the DOM (visible ones). */
    get renderedCount(): number {
        return this.rendered.size;
    }

    get range(): RowRange {
        return this.lastRange;
    }
}
