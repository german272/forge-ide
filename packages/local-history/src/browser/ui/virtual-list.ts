import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';

export interface VirtualListOptions {
    readonly className: string;
    readonly rowHeight: number;
    /** Builds the DOM of a row (called for visible rows only). */
    readonly renderRow: (index: number) => HTMLElement;
    readonly ariaLabel?: string;
    readonly overscan?: number;
}

/** Fixed-row-height virtualized list in plain DOM: only the visible rows (plus a few) exist. */
export class VirtualList implements Disposable {

    readonly node: HTMLDivElement;
    protected readonly spacer: HTMLDivElement;
    protected readonly toDispose = new DisposableCollection();
    protected count = 0;
    protected first = -1;
    protected last = -1;

    constructor(protected readonly options: VirtualListOptions) {
        this.node = document.createElement('div');
        this.node.className = options.className;
        this.node.tabIndex = 0;
        this.node.setAttribute('role', 'listbox');
        if (options.ariaLabel) {
            this.node.setAttribute('aria-label', options.ariaLabel);
        }
        this.spacer = document.createElement('div');
        this.spacer.style.position = 'relative';
        this.node.append(this.spacer);
        const onScroll = (): void => this.render(false);
        this.node.addEventListener('scroll', onScroll);
        const observer = new ResizeObserver(() => this.render(false));
        observer.observe(this.node);
        this.toDispose.push(Disposable.create(() => {
            this.node.removeEventListener('scroll', onScroll);
            observer.disconnect();
        }));
    }

    /** Rows that fit in the view (for Page Up / Page Down). */
    get pageSize(): number {
        return Math.max(1, Math.floor(this.node.clientHeight / this.options.rowHeight));
    }

    setCount(count: number): void {
        this.count = count;
        this.spacer.style.height = `${count * this.options.rowHeight}px`;
        this.render(true);
    }

    refresh(): void {
        this.render(true);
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
        this.render(false);
    }

    /** Index of the row an event happened in, or -1. */
    indexAt(target: EventTarget | null): number {
        const row = target instanceof Element ? target.closest<HTMLElement>('[data-index]') : null;
        return row && this.spacer.contains(row) ? Number(row.dataset.index) : -1;
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected render(force: boolean): void {
        const height = this.options.rowHeight;
        const overscan = this.options.overscan ?? 6;
        const view = this.node.clientHeight || window.innerHeight;
        const first = Math.max(0, Math.floor(this.node.scrollTop / height) - overscan);
        const last = Math.min(this.count, Math.ceil((this.node.scrollTop + view) / height) + overscan);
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
