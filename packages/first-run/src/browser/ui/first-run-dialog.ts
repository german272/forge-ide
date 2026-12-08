import '../../../src/browser/style/first-run.css';
import { AbstractDialog } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import type { FirstRunKeymap, FirstRunTheme } from '../../common/first-run-protocol.js';
import { isFirstRunKeymap, isFirstRunTheme, KEYMAP_OPTIONS, KeymapOption, THEME_OPTIONS, ThemeOption } from '../../common/first-run-options.js';

export interface FirstRunSelection {
    readonly keymap: FirstRunKeymap;
    readonly theme: FirstRunTheme;
}

export interface FirstRunDialogOptions {
    readonly initial: FirstRunSelection;
    /** Live preview: called on every theme pick (the contribution switches the theme without persisting it). */
    readonly previewTheme: (theme: FirstRunTheme) => void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

interface OptionGroup<T extends string> {
    readonly node: HTMLElement;
    readonly buttons: ReadonlyMap<T, HTMLButtonElement>;
}

/**
 * «Welcome to Forge IDE» (stage 7): keymap WebStorm / VS Code and theme Forge Dark / Light. Resolves with the
 * selection on Start, undefined on Escape / close (the caller applies the defaults).
 * DOM for e2e: `.forge-first-run-dialog`, options `[data-keymap=…]` / `[data-theme=…]` with `aria-checked`,
 * the Start button `[data-action="start"]`.
 */
export class FirstRunDialog extends AbstractDialog<FirstRunSelection> {

    protected keymap: FirstRunKeymap;
    protected theme: FirstRunTheme;
    protected readonly keymapGroup: OptionGroup<FirstRunKeymap>;
    protected readonly themeGroup: OptionGroup<FirstRunTheme>;

    constructor(protected readonly options: FirstRunDialogOptions) {
        super({ title: 'Welcome to Forge IDE', maxWidth: 640 });
        this.addClass('forge-first-run-dialog');
        this.keymap = options.initial.keymap;
        this.theme = options.initial.theme;

        const intro = element('p', 'forge-first-run-intro',
            'Pick your shortcuts and colours. You can change both later with "Forge: Choose Keymap and Theme…".');
        this.keymapGroup = this.createGroup<FirstRunKeymap>('keymap', 'Keymap', KEYMAP_OPTIONS.map(option => ({
            id: option.id,
            render: () => this.renderKeymap(option)
        })), id => this.selectKeymap(id));
        this.themeGroup = this.createGroup<FirstRunTheme>('theme', 'Theme', THEME_OPTIONS.map(option => ({
            id: option.id,
            render: () => this.renderTheme(option)
        })), id => this.selectTheme(id));
        const root = element('div', 'forge-first-run');
        root.append(intro, this.keymapGroup.node, this.themeGroup.node);
        this.contentNode.append(root);

        const start = this.appendAcceptButton('Start');
        start.dataset.action = 'start';
        this.refresh();
    }

    get value(): FirstRunSelection {
        return { keymap: this.keymap, theme: this.theme };
    }

    protected createGroup<T extends string>(
        kind: 'keymap' | 'theme', title: string,
        items: ReadonlyArray<{ readonly id: T; readonly render: () => HTMLElement[] }>,
        select: (id: T) => void
    ): OptionGroup<T> {
        const section = element('section', 'forge-first-run-section');
        section.dataset.section = kind;
        const heading = element('div', 'forge-first-run-heading', title);
        heading.id = `forge-first-run-${kind}-heading`;
        const group = element('div', 'forge-first-run-options');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-labelledby', heading.id);
        const buttons = new Map<T, HTMLButtonElement>();
        for (const item of items) {
            const button = element('button', 'forge-first-run-option');
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.dataset[kind] = item.id;
            button.append(...item.render());
            button.addEventListener('click', () => select(item.id));
            buttons.set(item.id, button);
            group.append(button);
        }
        // Arrow keys move the selection inside a radio group.
        group.addEventListener('keydown', event => {
            const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
            if (delta === 0) {
                return;
            }
            const ids = [...buttons.keys()];
            const current = ids.findIndex(id => buttons.get(id) === document.activeElement);
            const next = ids[(Math.max(current, 0) + delta + ids.length) % ids.length];
            select(next);
            buttons.get(next)?.focus();
            event.preventDefault();
            event.stopPropagation();
        });
        section.append(heading, group);
        return { node: section, buttons };
    }

    protected renderKeymap(option: KeymapOption): HTMLElement[] {
        const shortcuts = element('ul', 'forge-first-run-shortcuts');
        for (const example of option.examples) {
            const row = element('li', 'forge-first-run-shortcut');
            row.append(element('span', 'forge-first-run-shortcut-action', example.action), element('kbd', 'forge-first-run-kbd', example.keys));
            shortcuts.append(row);
        }
        return [this.renderTitle(option.label, option.id === 'webstorm'), element('span', 'forge-first-run-description', option.description), shortcuts];
    }

    protected renderTheme(option: ThemeOption): HTMLElement[] {
        return [this.renderTitle(option.label, option.id === 'forge-dark'), element('span', 'forge-first-run-description', option.description)];
    }

    protected renderTitle(label: string, isDefault: boolean): HTMLElement {
        const title = element('span', 'forge-first-run-option-title', label);
        if (isDefault) {
            title.append(element('span', 'forge-first-run-badge', 'Default'));
        }
        return title;
    }

    protected selectKeymap(id: FirstRunKeymap): void {
        this.keymap = id;
        this.refresh();
    }

    protected selectTheme(id: FirstRunTheme): void {
        if (this.theme !== id) {
            this.theme = id;
            this.options.previewTheme(id);
        }
        this.refresh();
    }

    protected refresh(): void {
        this.mark(this.keymapGroup.buttons, this.keymap);
        this.mark(this.themeGroup.buttons, this.theme);
    }

    protected mark<T extends string>(buttons: ReadonlyMap<T, HTMLButtonElement>, selected: T): void {
        for (const [id, button] of buttons) {
            const checked = id === selected;
            button.setAttribute('aria-checked', String(checked));
            button.classList.toggle('forge-first-run-option-selected', checked);
            // Roving tab stop: Tab enters a group at its selected option.
            button.tabIndex = checked ? 0 : -1;
        }
    }

    /** Enter on an option picks it and starts; anywhere else Enter starts with the current selection. */
    protected override handleEnter(event: KeyboardEvent): boolean | void {
        const target = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('.forge-first-run-option') : null;
        const keymap = target?.dataset.keymap;
        const theme = target?.dataset.theme;
        if (isFirstRunKeymap(keymap)) {
            this.selectKeymap(keymap);
        } else if (isFirstRunTheme(theme)) {
            this.selectTheme(theme);
        }
        return super.handleEnter(event);
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.keymapGroup.buttons.get(this.keymap)?.focus();
    }
}
