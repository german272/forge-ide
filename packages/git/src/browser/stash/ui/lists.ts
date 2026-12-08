import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { element, listen, themePx } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';

export interface SelectableListOptions<T> {
    readonly className: string;
    readonly ariaLabel: string;
    /** Several rows with Cmd/Ctrl / Shift + click. */
    readonly multi?: boolean;
    /** Content of a row (the row element itself is made by the list). */
    readonly render: (item: T, index: number) => HTMLElement[];
    readonly key: (item: T) => string;
    readonly onSelectionChange?: (selected: readonly T[]) => void;
    /** Double click / Enter. */
    readonly onOpen?: (item: T) => void;
    readonly onContextMenu?: (item: T | undefined, event: MouseEvent) => void;
}

/** A virtualized list with selection (single or multiple), keyboard navigation and a context menu hook. */
export class SelectableList<T> {

    readonly rows: VirtualRows;
    protected items: readonly T[] = [];
    protected readonly selected = new Set<number>();
    protected anchor = -1;
    protected focused = -1;
    protected readonly toDispose = new DisposableCollection();

    constructor(protected readonly options: SelectableListOptions<T>) {
        this.rows = new VirtualRows({
            className: `forge-stash-list ${options.className}`,
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderRow(index),
            role: 'listbox',
            ariaLabel: options.ariaLabel
        });
        this.toDispose.push(this.rows);
        const node = this.rows.node;
        node.tabIndex = 0;
        if (options.multi) {
            node.setAttribute('aria-multiselectable', 'true');
        }
        listen(this.toDispose, node, 'mousedown', event => {
            const index = this.indexAt(event.target);
            if (index === undefined || event.button !== 0) {
                return;
            }
            this.click(index, event.shiftKey, event.metaKey || event.ctrlKey);
        });
        listen(this.toDispose, node, 'dblclick', event => {
            const index = this.indexAt(event.target);
            if (index !== undefined && this.items[index] !== undefined) {
                this.options.onOpen?.(this.items[index]);
            }
        });
        listen(this.toDispose, node, 'contextmenu', event => {
            event.preventDefault();
            event.stopPropagation();
            const index = this.indexAt(event.target);
            if (index !== undefined && !this.selected.has(index)) {
                this.select([index]);
            }
            this.options.onContextMenu?.(index !== undefined ? this.items[index] : undefined, event);
        });
        listen(this.toDispose, node, 'keydown', event => this.onKeyDown(event));
    }

    get node(): HTMLElement {
        return this.rows.node;
    }

    get selection(): T[] {
        return [...this.selected].sort((a, b) => a - b).map(index => this.items[index]).filter((item): item is T => item !== undefined);
    }

    get length(): number {
        return this.items.length;
    }

    /** New items; the selection is kept for items with the same key (else the first row is selected when `selectFirst`). */
    setItems(items: readonly T[], selectFirst = true): void {
        const keys = new Set(this.selection.map(item => this.options.key(item)));
        this.items = items;
        this.selected.clear();
        items.forEach((item, index) => {
            if (keys.has(this.options.key(item))) {
                this.selected.add(index);
            }
        });
        if (this.selected.size === 0 && selectFirst && items.length > 0) {
            this.selected.add(0);
        }
        this.focused = this.selected.size > 0 ? Math.min(...this.selected) : -1;
        this.anchor = this.focused;
        this.rows.setCount(items.length);
        this.options.onSelectionChange?.(this.selection);
    }

    select(indexes: readonly number[]): void {
        this.selected.clear();
        for (const index of indexes) {
            if (index >= 0 && index < this.items.length) {
                this.selected.add(index);
            }
        }
        this.focused = indexes.length > 0 ? indexes[indexes.length - 1] : -1;
        this.anchor = this.focused;
        if (this.focused >= 0) {
            this.rows.scrollToIndex(this.focused);
        }
        this.rows.refresh();
        this.options.onSelectionChange?.(this.selection);
    }

    focus(): void {
        this.node.focus();
    }

    refresh(): void {
        this.rows.refresh();
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected click(index: number, range: boolean, toggle: boolean): void {
        if (this.options.multi && range && this.anchor >= 0) {
            const [from, to] = this.anchor <= index ? [this.anchor, index] : [index, this.anchor];
            this.selected.clear();
            for (let i = from; i <= to; i++) {
                this.selected.add(i);
            }
            this.focused = index;
        } else if (this.options.multi && toggle) {
            if (this.selected.has(index)) {
                this.selected.delete(index);
            } else {
                this.selected.add(index);
            }
            this.focused = index;
            this.anchor = index;
        } else {
            this.select([index]);
            return;
        }
        this.rows.refresh();
        this.options.onSelectionChange?.(this.selection);
    }

    protected onKeyDown(event: KeyboardEvent): void {
        const count = this.items.length;
        if (count === 0) {
            return;
        }
        const page = Math.max(1, Math.floor(this.node.clientHeight / this.rows.rowHeight) - 1);
        let target: number | undefined;
        switch (event.key) {
            case 'ArrowDown': target = Math.min(count - 1, this.focused + 1); break;
            case 'ArrowUp': target = Math.max(0, this.focused < 0 ? 0 : this.focused - 1); break;
            case 'PageDown': target = Math.min(count - 1, this.focused + page); break;
            case 'PageUp': target = Math.max(0, this.focused - page); break;
            case 'Home': target = 0; break;
            case 'End': target = count - 1; break;
            case 'Enter':
                if (this.focused >= 0) {
                    this.options.onOpen?.(this.items[this.focused]);
                }
                event.preventDefault();
                return;
            default:
                return;
        }
        event.preventDefault();
        this.click(target, event.shiftKey, false);
        this.rows.scrollToIndex(target);
    }

    protected indexAt(target: EventTarget | null): number | undefined {
        const row = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-index]') : null;
        if (!row || !this.node.contains(row)) {
            return undefined;
        }
        const index = Number(row.dataset.index);
        return Number.isInteger(index) && index < this.items.length ? index : undefined;
    }

    protected renderRow(index: number): HTMLElement {
        const item = this.items[index];
        const row = element('div', 'forge-stash-row');
        row.setAttribute('role', 'option');
        const selected = this.selected.has(index);
        row.classList.toggle('forge-stash-row-selected', selected);
        row.classList.toggle('forge-stash-row-focused', index === this.focused);
        row.setAttribute('aria-selected', String(selected));
        if (item !== undefined) {
            row.append(...this.options.render(item, index));
        }
        return row;
    }
}

export interface CheckListOptions<T> {
    readonly className: string;
    readonly ariaLabel: string;
    readonly label: (item: T) => HTMLElement[];
}

/** A virtualized list of checkboxes (file choosers of the Shelve / Unshelve dialogs). */
export class CheckList<T> {

    readonly rows: VirtualRows;
    protected readonly checked = new Set<number>();
    protected readonly toDispose = new DisposableCollection();
    readonly onChange: (() => void)[] = [];

    constructor(protected readonly items: readonly T[], initiallyChecked: (item: T) => boolean, protected readonly options: CheckListOptions<T>) {
        items.forEach((item, index) => {
            if (initiallyChecked(item)) {
                this.checked.add(index);
            }
        });
        this.rows = new VirtualRows({
            className: `forge-stash-checklist ${options.className}`,
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderRow(index),
            role: 'list',
            ariaLabel: options.ariaLabel
        });
        this.toDispose.push(this.rows);
        listen(this.toDispose, this.rows.node, 'change', event => {
            const input = event.target;
            if (input instanceof HTMLInputElement && input.dataset.index !== undefined) {
                const index = Number(input.dataset.index);
                if (input.checked) {
                    this.checked.add(index);
                } else {
                    this.checked.delete(index);
                }
                this.onChange.forEach(listener => listener());
            }
        });
        this.rows.setCount(items.length);
    }

    get node(): HTMLElement {
        return this.rows.node;
    }

    get values(): T[] {
        return this.items.filter((_, index) => this.checked.has(index));
    }

    setAll(checked: boolean): void {
        this.checked.clear();
        if (checked) {
            this.items.forEach((_, index) => this.checked.add(index));
        }
        this.rows.refresh();
        this.onChange.forEach(listener => listener());
    }

    dispose(): void {
        this.toDispose.dispose();
    }

    protected renderRow(index: number): HTMLElement {
        const item = this.items[index];
        const row = element('label', 'forge-stash-row forge-stash-check-row');
        const input = element('input');
        input.type = 'checkbox';
        input.checked = this.checked.has(index);
        input.dataset.index = String(index);
        row.append(input);
        if (item !== undefined) {
            row.append(...this.options.label(item));
        }
        return row;
    }
}
