import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';

export interface VirtualRowsOptions {
    readonly className: string;
    readonly rowHeight: number;
    /** Builds the DOM of a row (called for visible rows only). */
    readonly renderRow: (index: number) => HTMLElement;
    readonly overscan?: number;
}

/**
 * Fixed-row-height virtualized list in plain DOM: only the visible rows (plus a few) exist. The node scrolls;
 * its height comes from CSS (a flex child).
 */
export class VirtualRows implements Disposable {

    readonly node: HTMLDivElement;
    protected readonly spacer: HTMLDivElement;
    protected readonly toDispose = new DisposableCollection();
    protected count = 0;
    protected first = -1;
    protected last = -1;

    constructor(protected readonly options: VirtualRowsOptions) {
        this.node = document.createElement('div');
        this.node.className = options.className;
        this.node.setAttribute('role', 'rowgroup');
        this.node.style.position = 'relative';
        this.node.style.overflowY = 'auto';
        this.spacer = document.createElement('div');
        this.spacer.style.position = 'relative';
        this.node.append(this.spacer);
        const onScroll = () => this.render(false);
        this.node.addEventListener('scroll', onScroll, { passive: true });
        const observer = new ResizeObserver(() => this.render(false));
        observer.observe(this.node);
        this.toDispose.push(Disposable.create(() => {
            this.node.removeEventListener('scroll', onScroll);
            observer.disconnect();
        }));
    }

    setCount(count: number): void {
        this.count = count;
        this.spacer.style.height = `${count * this.options.rowHeight}px`;
        this.render(true);
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected render(force: boolean): void {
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
