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

export function codicon(name: string, className = ''): HTMLSpanElement {
    const node = element('span', `codicon codicon-${name}${className ? ` ${className}` : ''}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

/** A Theia button with a `data-action` for e2e. */
export function actionButton(action: string, label: string, options: { secondary?: boolean; title?: string; disabled?: boolean } = {}): HTMLButtonElement {
    const node = element('button', `theia-button forge-plugins-action${options.secondary ? ' secondary' : ''}`, label);
    node.type = 'button';
    node.dataset.action = action;
    if (options.title) {
        node.title = options.title;
    }
    node.disabled = !!options.disabled;
    return node;
}

/** addEventListener that is removed with the collection. */
export function listen<K extends keyof HTMLElementEventMap>(toDispose: DisposableCollection, target: HTMLElement, type: K, listener: (event: HTMLElementEventMap[K]) => void): void {
    target.addEventListener(type, listener);
    toDispose.push(Disposable.create(() => target.removeEventListener(type, listener)));
}

/** A CSS length variable of the theme in px (e.g. `--forge-row-height`), with a fallback. */
export function themePx(variable: string, fallback: number): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue(variable));
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Plugin icon: the image when there is one, else the extensions codicon. */
export function pluginIcon(url: string | undefined, className: string): HTMLElement {
    if (!url) {
        return codicon('extensions', `${className} forge-plugins-icon-fallback`);
    }
    const image = element('img', className);
    image.src = url;
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => image.replaceWith(codicon('extensions', `${className} forge-plugins-icon-fallback`)), { once: true });
    return image;
}

export function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return typeof error === 'string' ? error : String(error);
}
