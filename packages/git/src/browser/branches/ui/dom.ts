import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';

/** `<tag class="…">text</tag>` */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

export function icon(name: string, className = ''): HTMLSpanElement {
    const node = element('span', `forge-icon forge-icon-${name}${className ? ` ${className}` : ''}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

export function codicon(name: string, className = ''): HTMLSpanElement {
    const node = element('span', `codicon codicon-${name}${className ? ` ${className}` : ''}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

export function button(className: string, label: string, title?: string): HTMLButtonElement {
    const node = element('button', className, label);
    node.type = 'button';
    if (title) {
        node.title = title;
    }
    return node;
}

/** addEventListener that is removed with the collection. */
export function listen<K extends keyof HTMLElementEventMap>(toDispose: DisposableCollection, target: HTMLElement, type: K, listener: (event: HTMLElementEventMap[K]) => void, capture?: boolean): void;
export function listen<K extends keyof DocumentEventMap>(toDispose: DisposableCollection, target: Document, type: K, listener: (event: DocumentEventMap[K]) => void, capture?: boolean): void;
export function listen<K extends keyof WindowEventMap>(toDispose: DisposableCollection, target: Window, type: K, listener: (event: WindowEventMap[K]) => void, capture?: boolean): void;
export function listen(toDispose: DisposableCollection, target: EventTarget, type: string, listener: (event: never) => void, capture = false): void {
    const handler = listener as unknown as EventListener;
    target.addEventListener(type, handler, capture);
    toDispose.push(Disposable.create(() => target.removeEventListener(type, handler, capture)));
}

/** A CSS length variable of the theme in px (e.g. `--forge-row-height`), with a fallback. */
export function themePx(variable: string, fallback: number): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue(variable));
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Places a fixed popup under the anchor (left-aligned), or above it when there is no room below
 * (the status bar item); centered near the top of the window without an anchor. Kept inside the window.
 */
export function positionPopup(node: HTMLElement, anchor: HTMLElement | undefined, gap = 4): void {
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const margin = gap * 2;
    let left: number;
    let top: number;
    if (anchor && anchor.isConnected) {
        const rect = anchor.getBoundingClientRect();
        left = rect.left;
        top = rect.bottom + gap;
        if (top + height > window.innerHeight - margin && rect.top - gap - height >= margin) {
            top = rect.top - gap - height;
            left = rect.right - width;
        }
    } else {
        left = (window.innerWidth - width) / 2;
        top = Math.max(margin, Math.round(window.innerHeight * 0.12));
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
}
