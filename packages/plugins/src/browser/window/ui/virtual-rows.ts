import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { element } from './dom.js';

export interface VirtualRowsOptions {
    readonly className: string;
    readonly rowHeight: number;
    /** Builds the DOM of a row (called for visible rows only). */
    readonly renderRow: (index: number) => HTMLElement;
    readonly ariaLabel?: string;
    readonly overscan?: number;
}

/**
 * Fixed-row-height virtualized list in plain DOM: only the visible rows (plus a few) exist. The container
 * scrolls; its height comes from CSS (a flex child).
 */
export class VirtualRows implements Disposable {

    readonly node: HTMLDivElement;
    protected readonly spacer: HTMLDivElement;
    protected readonly toDispose = new DisposableCollection();
    protected count = 0;
    protected first = -1;
    protected last = -1;

    constructor(protected readonly options: VirtualRowsOptions) {
        this.node = element('div', `forge-plugins-vlist ${options.className}`);
        this.node.setAttribute('role', 'listbox');
        this.node.tabIndex = 0;
        if (options.ariaLabel) {
            this.node.setAttribute('aria-label', options.ariaLabel);
        }
        this.spacer = element('div', 'forge-plugins-vlist-spacer');
        this.node.append(this.spacer);
        const onScroll = (): void => this.renderVisible(false);
        this.node.addEventListener('scroll', onScroll);
        this.toDispose.push(Disposable.create(() => this.node.removeEventListener('scroll', onScroll)));
        const observer = new ResizeObserver(() => this.renderVisible(false));
        observer.observe(this.node);
        this.toDispose.push(Disposable.create(() => observer.disconnect()));
    }

    get rowCount(): number {
        return this.count;
    }

    setCount(count: number): void {
        this.count = count;
        this.spacer.style.height = `${count * this.options.rowHeight}px`;
        this.renderVisible(true);
    }

    refresh(): void {
        this.renderVisible(true);
    }

    scrollToIndex(index: number): void {
        if (index < 0 || index >= this.count) {
            return;
        }
        const height = this.options.rowHeight;
        const top = index * height;
        if (top < this.node.scrollTop) {
            this.node.scrollTop = top;
        } else if (top + height > this.node.scrollTop + this.node.clientHeight) {
            this.node.scrollTop = top + height - this.node.clientHeight;
        }
        this.renderVisible(false);
    }

    /** Index of the row an event target belongs to; -1 outside rows. */
    indexAt(target: EventTarget | null): number {
        const row = target instanceof Element ? target.closest<HTMLElement>('[data-index]') : null;
        return row && this.spacer.contains(row) ? Number(row.dataset.index) : -1;
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected renderVisible(force: boolean): void {
        const height = this.options.rowHeight;
        const overscan = this.options.overscan ?? 6;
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
