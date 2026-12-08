/** Small DOM helpers of the diff and gutter UI (plain DOM: these live inside Monaco and the editor widget). */

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: Node[]): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.append(...children);
    return node;
}

/** A button that does not take the focus from the editor when clicked. */
export function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
    const node = element('button', className);
    node.type = 'button';
    node.textContent = text;
    node.addEventListener('mousedown', event => event.preventDefault());
    node.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
    });
    return node;
}
