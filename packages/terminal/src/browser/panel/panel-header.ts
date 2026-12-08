import { Widget } from '@theia/core/lib/browser/widgets/widget';
import type { TerminalActivity } from '../../common/terminal-types.js';
import { TerminalDom } from '../terminal-service-api.js';

/** Glyphs of the activity indicator, the same as on the strip; colours come from CSS by `data-activity`. */
export const ACTIVITY_GLYPHS: Readonly<Record<TerminalActivity, string>> = {
    idle: '●',
    running: '◉',
    success: '✓',
    error: '✕',
    stopped: '●'
};

export interface HeaderTab {
    readonly id: string;
    readonly name: string;
    readonly activity: TerminalActivity;
    readonly badge: boolean;
    readonly active: boolean;
}

export interface HeaderModel {
    readonly tabs: readonly HeaderTab[];
    readonly showRestartAll: boolean;
    readonly hasProfiles: boolean;
}

export interface HeaderActions {
    activateTab(tabId: string): void;
    closeTab(tabId: string): void;
    renameTab(tabId: string): void;
    tabContextMenu(tabId: string, event: MouseEvent): void;
    newTab(): void;
    chooseProfile(): void;
    restartAll(): void;
    toggleMaximized(): void;
    hide(): void;
}

const TAB_ACTIVE_CLASS = 'forge-terminal-panel-tab-active';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

function iconButton(className: string, icon: string, title: string): HTMLButtonElement {
    const button = element('button', `forge-terminal-header-button ${className}`);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.append(element('span', icon));
    return button;
}

/**
 * The panel header (plain DOM, updated in place): "Terminal", tabs with indicators, [+] and the
 * profile arrow, and Restart All / Hide on the right. Project scripts live in the title bar run group;
 * splits and maximize are in the context menus, Cmd+Shift+D and a double click on the header.
 */
export class PanelHeader extends Widget {

    protected readonly tabsNode = element('div', 'forge-terminal-panel-tabs');
    protected readonly spacer = element('div', 'forge-terminal-panel-spacer');
    protected readonly profileButton = iconButton('forge-terminal-panel-profile', 'forge-icon forge-icon-chevron-down', 'New Terminal with Profile…');
    protected readonly restartAllButton = element('button', `forge-terminal-button ${TerminalDom.RESTART_ALL_CLASS}`, '▶ Restart All');

    protected readonly tabNodes = new Map<string, HTMLElement>();

    constructor(protected readonly actions: HeaderActions) {
        super();
        this.addClass('forge-terminal-panel-header');
        const title = element('span', 'forge-terminal-panel-title', 'Terminal');
        const add = iconButton('forge-terminal-panel-add', 'forge-icon forge-icon-plus', 'New Terminal');
        this.restartAllButton.type = 'button';
        this.restartAllButton.title = 'Restart all stopped terminals';
        const hide = iconButton('forge-terminal-panel-hide', 'forge-icon forge-icon-minimize', 'Hide');
        const actionsNode = element('div', 'forge-terminal-panel-actions');
        actionsNode.append(this.restartAllButton, hide);
        this.node.append(title, this.tabsNode, add, this.profileButton, this.spacer, actionsNode);

        this.onClick(add, () => this.actions.newTab());
        this.onClick(this.profileButton, () => this.actions.chooseProfile());
        this.onClick(this.restartAllButton, () => this.actions.restartAll());
        this.onClick(hide, () => this.actions.hide());

        this.tabsNode.addEventListener('click', event => this.onTabClick(event));
        this.tabsNode.addEventListener('auxclick', event => this.onTabAuxClick(event));
        this.tabsNode.addEventListener('mousedown', event => {
            if (event.button === 1) {
                event.preventDefault(); // no autoscroll
            }
        });
        this.tabsNode.addEventListener('contextmenu', event => {
            const tabId = this.tabIdOf(event);
            if (tabId) {
                event.preventDefault();
                this.actions.tabContextMenu(tabId, event);
            }
        });
        this.node.addEventListener('dblclick', event => this.onDoubleClick(event));
    }

    protected onClick(node: HTMLElement, action: () => void): void {
        node.addEventListener('click', event => {
            event.stopPropagation();
            action();
        });
    }

    protected tabIdOf(event: Event): string | undefined {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${TerminalDom.PANEL_TAB_CLASS}`) : null;
        return target?.dataset.tabId;
    }

    protected onTabClick(event: MouseEvent): void {
        const tabId = this.tabIdOf(event);
        if (!tabId) {
            return;
        }
        if (event.target instanceof Element && event.target.closest('.forge-terminal-panel-tab-close')) {
            this.actions.closeTab(tabId);
        } else {
            this.actions.activateTab(tabId);
        }
    }

    protected onTabAuxClick(event: MouseEvent): void {
        const tabId = this.tabIdOf(event);
        if (tabId && event.button === 1) {
            event.preventDefault();
            this.actions.closeTab(tabId);
        }
    }

    protected onDoubleClick(event: MouseEvent): void {
        const target = event.target instanceof Element ? event.target : undefined;
        const tabId = this.tabIdOf(event);
        if (tabId) {
            this.actions.renameTab(tabId);
        } else if (!target?.closest('button')) {
            this.actions.toggleMaximized();
        }
    }

    // ------------------------------------------------------------------ rendering

    setModel(model: HeaderModel): void {
        this.renderTabs(model.tabs);
        this.profileButton.hidden = !model.hasProfiles;
        this.restartAllButton.hidden = !model.showRestartAll;
    }

    protected renderTabs(tabs: readonly HeaderTab[]): void {
        const seen = new Set<string>();
        let previous: HTMLElement | undefined;
        for (const tab of tabs) {
            seen.add(tab.id);
            let node = this.tabNodes.get(tab.id);
            if (!node) {
                node = this.createTab(tab.id);
                this.tabNodes.set(tab.id, node);
            }
            this.updateTab(node, tab);
            const expected: Element | null = previous ? previous.nextElementSibling : this.tabsNode.firstElementChild;
            if (expected !== node) {
                this.tabsNode.insertBefore(node, expected);
            }
            previous = node;
        }
        for (const [id, node] of this.tabNodes) {
            if (!seen.has(id)) {
                node.remove();
                this.tabNodes.delete(id);
            }
        }
    }

    protected createTab(tabId: string): HTMLElement {
        const node = element('div', TerminalDom.PANEL_TAB_CLASS);
        node.dataset.tabId = tabId;
        node.setAttribute('role', 'tab');
        const close = element('span', 'forge-terminal-panel-tab-close forge-icon forge-icon-close');
        close.title = 'Close';
        node.append(element('span', 'forge-terminal-indicator'), element('span', 'forge-terminal-panel-tab-label'), element('span', 'forge-terminal-panel-tab-badge'), close);
        return node;
    }

    protected updateTab(node: HTMLElement, tab: HeaderTab): void {
        if (node.dataset.activity !== tab.activity) {
            node.dataset.activity = tab.activity;
            const indicator = node.children[0] as HTMLElement;
            indicator.textContent = ACTIVITY_GLYPHS[tab.activity];
        }
        const label = node.children[1] as HTMLElement;
        if (label.textContent !== tab.name) {
            label.textContent = tab.name;
            node.title = tab.name;
        }
        (node.children[2] as HTMLElement).hidden = !tab.badge || tab.active;
        if (node.classList.contains(TAB_ACTIVE_CLASS) !== tab.active) {
            node.classList.toggle(TAB_ACTIVE_CLASS, tab.active);
            node.setAttribute('aria-selected', String(tab.active));
        }
    }
}
