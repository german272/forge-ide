import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { element, listen } from './dom.js';

export interface VirtualRowsOptions {
    readonly className: string;
    readonly rowHeight: number;
    /** Builds the DOM of a row (called for visible rows only). */
    readonly renderRow: (index: number) => HTMLElement;
    readonly role?: string;
    readonly ariaLabel?: string;
    /** Rows rendered above and below the visible ones. */
    readonly overscan?: number;
}

const DEFAULT_OVERSCAN = 6;

/**
 * Fixed-row-height virtualized list in plain DOM: only the visible rows (plus a few) exist. The
 * container scrolls; its height comes from CSS (a flex child, or `max-height` for popups — without a
 * height it grows with the content up to the max).
 */
export class VirtualRows implements Disposable {

    readonly node: HTMLDivElement;
    protected readonly spacer: HTMLDivElement;
    protected readonly toDispose = new DisposableCollection();
    protected count = 0;
    protected first = -1;
    protected last = -1;

    constructor(protected readonly options: VirtualRowsOptions) {
        this.node = element('div', `forge-git-vlist ${options.className}`);
        if (options.role) {
            this.node.setAttribute('role', options.role);
        }
        if (options.ariaLabel) {
            this.node.setAttribute('aria-label', options.ariaLabel);
        }
        this.spacer = element('div', 'forge-git-vlist-spacer');
        this.node.append(this.spacer);
        listen(this.toDispose, this.node, 'scroll', () => this.renderVisible(false));
        const observer = new ResizeObserver(() => this.renderVisible(false));
        observer.observe(this.node);
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
    }

    get rowCount(): number {
        return this.count;
    }

    get rowHeight(): number {
        return this.options.rowHeight;
    }

    /** New row count; re-renders the visible rows (their content may have changed too). */
    setCount(count: number): void {
        this.count = count;
        this.spacer.style.height = `${count * this.options.rowHeight}px`;
        this.renderVisible(true);
    }

    /** Re-renders the visible rows. */
    refresh(): void {
        this.renderVisible(true);
    }

    scrollToIndex(index: number): void {
        if (index < 0 || index >= this.count) {
            return;
        }
        const top = index * this.options.rowHeight;
        const view = this.node.clientHeight;
        if (top < this.node.scrollTop) {
            this.node.scrollTop = top;
        } else if (top + this.options.rowHeight > this.node.scrollTop + view) {
            this.node.scrollTop = top + this.options.rowHeight - view;
        }
        this.renderVisible(false);
    }

    scrollToBottom(): void {
        this.node.scrollTop = this.node.scrollHeight;
        this.renderVisible(false);
    }

    /** At (or within one row of) the bottom: new rows keep it scrolled down. */
    isAtBottom(): boolean {
        return this.node.scrollTop + this.node.clientHeight >= this.node.scrollHeight - this.options.rowHeight;
    }

    /** The row element of an index, when it is rendered. */
    rowElement(index: number): HTMLElement | undefined {
        return this.spacer.querySelector<HTMLElement>(`:scope > [data-index="${index}"]`) ?? undefined;
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected renderVisible(force: boolean): void {
        const height = this.options.rowHeight;
        const overscan = this.options.overscan ?? DEFAULT_OVERSCAN;
        const viewHeight = this.node.clientHeight || window.innerHeight;
        const first = Math.max(0, Math.floor(this.node.scrollTop / height) - overscan);
        const last = Math.min(this.count, Math.ceil((this.node.scrollTop + viewHeight) / height) + overscan);
        if (!force && first === this.first && last === this.last) {
            return;
        }
        this.first = first;
        this.last = last;
        const rows: HTMLElement[] = [];
        for (let index = first; index < last; index++) {
            const row = this.options.renderRow(index);
            row.dataset.index = String(index);
            row.style.position = 'absolute';
            row.style.left = '0';
            row.style.right = '0';
            row.style.top = `${index * height}px`;
            row.style.height = `${height}px`;
            rows.push(row);
        }
        this.spacer.replaceChildren(...rows);
    }
}
