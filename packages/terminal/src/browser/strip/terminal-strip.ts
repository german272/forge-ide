import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { BoxLayout, Panel, Widget } from '@theia/core/shared/@lumino/widgets';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { PreferenceService } from '@theia/core/lib/common/preferences/preference-service';
import { ContextMenuRenderer } from '@theia/core/lib/browser/context-menu-renderer';
import { aggregateActivity } from '../../common/terminal-model.js';
import { TerminalPreferenceNames } from '../../common/terminal-preferences.js';
import type { TerminalActivity, TerminalTab } from '../../common/terminal-types.js';
import { TerminalDom } from '../terminal-service-api.js';
import { ForgeTerminalServiceImpl } from '../service/forge-terminal-service.js';
import { TerminalStripActions } from './strip-actions.js';

/** Context menu of a strip button (args: [tabId]). */
export const TERMINAL_STRIP_CONTEXT_MENU = ['forge-terminal-strip-context'];

const ACTIVITY_LABEL: Readonly<Record<TerminalActivity, string>> = {
    idle: 'ready',
    running: 'running',
    success: 'finished',
    error: 'failed',
    stopped: 'stopped'
};

/**
 * The terminal strip left of the status bar (spec "Терминальная полоса"): a button per terminal with
 * its indicator and badge, [+] and the profile arrow; or one `>_ N` button in compact mode.
 * Plain DOM, keyed updates, no xterm: it costs nothing until terminals exist.
 */
@injectable()
export class TerminalStripWidget extends Widget {

    @inject(ForgeTerminalServiceImpl) protected readonly terminals!: ForgeTerminalServiceImpl;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ContextMenuRenderer) protected readonly contextMenu!: ContextMenuRenderer;
    @inject(TerminalStripActions) protected readonly actions!: TerminalStripActions;

    protected readonly toDispose = new DisposableCollection();
    protected readonly icon = document.createElement('span');
    protected readonly list = document.createElement('div');
    protected readonly more = document.createElement('button');
    protected readonly add = document.createElement('button');
    protected readonly profilesButton = document.createElement('button');
    protected readonly compact = document.createElement('button');
    protected readonly items = new Map<string, HTMLButtonElement>();
    protected host: Panel | undefined;
    protected hostWidth = -1;
    protected renderFrame: number | undefined;
    protected resizeObserver: ResizeObserver | undefined;

    @postConstruct()
    protected init(): void {
        this.id = TerminalDom.STRIP_ID;
        this.addClass('forge-terminal-strip');
        this.node.setAttribute('role', 'toolbar');
        this.node.setAttribute('aria-label', 'Terminals');

        this.icon.className = 'forge-terminal-strip-icon';
        this.icon.textContent = '>_';
        this.icon.title = 'Show / hide the terminal panel';

        this.list.className = 'forge-terminal-strip-list';

        this.more.className = 'forge-terminal-strip-more';
        this.more.title = 'All terminals';
        this.more.textContent = '⋯';

        this.add.id = TerminalDom.STRIP_ADD_ID;
        this.add.className = 'forge-terminal-strip-add';
        this.add.title = 'New terminal in the project root';
        this.add.textContent = '+';

        this.profilesButton.className = 'forge-terminal-strip-profiles';
        this.profilesButton.title = 'New terminal with a shell profile';
        this.profilesButton.setAttribute('aria-label', this.profilesButton.title);

        this.compact.className = 'forge-terminal-strip-compact';
        for (const button of [this.more, this.add, this.profilesButton, this.compact]) {
            button.type = 'button';
        }
        this.node.append(this.icon, this.list, this.more, this.add, this.profilesButton, this.compact);

        this.list.addEventListener('click', event => this.onItemClick(event));
        this.list.addEventListener('mousedown', event => {
            if (event.button === 1) {
                // No autoscroll cursor on middle click.
                event.preventDefault();
            }
        });
        this.list.addEventListener('auxclick', event => this.onItemAuxClick(event));
        this.list.addEventListener('contextmenu', event => this.onItemContextMenu(event));
        this.list.addEventListener('wheel', event => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                this.list.scrollLeft += event.deltaY;
                event.preventDefault();
            }
        }, { passive: false });
        this.icon.addEventListener('click', () => this.actions.togglePanel());
        this.add.addEventListener('click', () => this.actions.newTerminal());
        this.profilesButton.addEventListener('click', () => this.actions.newTerminalWithProfile());
        this.more.addEventListener('click', () => this.actions.pickTerminal());
        this.compact.addEventListener('click', event => this.actions.toggleActive(event.timeStamp));
        this.compact.addEventListener('contextmenu', event => {
            const tabId = this.terminals.activeTabId;
            if (tabId) {
                this.openContextMenu(event, tabId);
            }
        });

        this.toDispose.push(this.terminals.onDidChange(() => this.scheduleRender()));
        this.toDispose.push(this.terminals.onDidChangePanelVisibility(() => this.scheduleRender()));
        this.toDispose.push(this.preferences.onPreferenceChanged(change => {
            if (change.preferenceName === TerminalPreferenceNames.STRIP_MODE) {
                this.scheduleRender();
            }
        }));
        this.render();
    }

    override dispose(): void {
        if (this.renderFrame !== undefined) {
            cancelAnimationFrame(this.renderFrame);
        }
        this.toDispose.dispose();
        super.dispose();
    }

    /** Puts the strip into the shell's status strip host and keeps the host as wide as the strip. */
    attachToHost(host: Panel): void {
        this.host = host;
        host.addWidget(this);
        if (typeof ResizeObserver === 'function') {
            this.resizeObserver = new ResizeObserver(() => this.syncHostWidth());
            this.resizeObserver.observe(this.node);
            this.resizeObserver.observe(this.list);
            this.toDispose.push({ dispose: () => this.resizeObserver?.disconnect() });
        }
        this.syncHostWidth();
    }

    protected get compactMode(): boolean {
        return this.preferences.get<string>(TerminalPreferenceNames.STRIP_MODE, 'strip') === 'compact';
    }

    protected scheduleRender(): void {
        if (this.renderFrame === undefined) {
            this.renderFrame = requestAnimationFrame(() => {
                this.renderFrame = undefined;
                this.render();
            });
        }
    }

    protected render(): void {
        const tabs = this.terminals.tabs;
        const compact = this.compactMode;
        const activeTabId = this.terminals.panelVisible ? this.terminals.activeTabId : undefined;
        this.toggleClass('forge-terminal-strip-compact-mode', compact);
        if (compact) {
            this.renderCompact(tabs, activeTabId !== undefined);
            this.renderItems([], undefined);
        } else {
            this.renderItems(tabs, activeTabId);
        }
        if (!this.resizeObserver) {
            this.syncHostWidth();
        }
    }

    protected renderItems(tabs: readonly TerminalTab[], activeTabId: string | undefined): void {
        const seen = new Set<string>();
        let previous: Element | null = null;
        for (const tab of tabs) {
            seen.add(tab.id);
            let item = this.items.get(tab.id);
            if (!item) {
                item = this.createItem(tab.id);
                this.items.set(tab.id, item);
            }
            this.updateItem(item, tab, activeTabId === tab.id);
            const expected: Element | null = previous ? previous.nextElementSibling : this.list.firstElementChild;
            if (expected !== item) {
                this.list.insertBefore(item, expected);
            }
            previous = item;
        }
        for (const [tabId, item] of this.items) {
            if (!seen.has(tabId)) {
                item.remove();
                this.items.delete(tabId);
            }
        }
        if (activeTabId) {
            this.revealItem(this.items.get(activeTabId));
        }
    }

    protected createItem(tabId: string): HTMLButtonElement {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = TerminalDom.STRIP_ITEM_CLASS;
        item.dataset.tabId = tabId;
        const indicator = document.createElement('span');
        indicator.className = 'forge-terminal-strip-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'forge-terminal-strip-name';
        item.append(indicator, name);
        return item;
    }

    protected updateItem(item: HTMLButtonElement, tab: TerminalTab, active: boolean): void {
        const activity = this.terminals.tabActivity(tab.id);
        if (item.dataset.activity !== activity) {
            item.dataset.activity = activity;
        }
        const name = item.querySelector<HTMLElement>('.forge-terminal-strip-name');
        if (name && name.textContent !== tab.name) {
            name.textContent = tab.name;
        }
        item.classList.toggle('forge-terminal-strip-item-active', active);
        item.setAttribute('aria-pressed', String(active));
        const session = this.terminals.getSession(tab.activeSessionId);
        const title = `${tab.name}: ${ACTIVITY_LABEL[activity]}${session?.cwd ? `\n${session.cwd}` : ''}\nClick: show / hide · Middle click: close · Right click: more`;
        if (item.title !== title) {
            item.title = title;
        }
        this.setBadge(item, tab.badge);
    }

    protected renderCompact(tabs: readonly TerminalTab[], panelVisible: boolean): void {
        const activity = aggregateActivity(tabs.map(tab => this.terminals.tabActivity(tab.id)));
        const label = `>_ ${tabs.length}`;
        if (this.compact.textContent !== label) {
            // The badge element is re-added by setBadge below.
            this.compact.textContent = label;
        }
        this.compact.dataset.activity = tabs.length > 0 ? activity : 'idle';
        this.compact.classList.toggle('forge-terminal-strip-item-active', panelVisible);
        this.compact.title = `${tabs.length} terminal${tabs.length === 1 ? '' : 's'}: click to show / hide`;
        this.setBadge(this.compact, tabs.some(tab => tab.badge));
    }

    protected setBadge(element: HTMLElement, badge: boolean): void {
        const existing = element.querySelector(`.${TerminalDom.STRIP_BADGE_CLASS}`);
        if (badge && !existing) {
            const dot = document.createElement('span');
            dot.className = TerminalDom.STRIP_BADGE_CLASS;
            dot.setAttribute('aria-label', 'new output');
            element.append(dot);
        } else if (!badge && existing) {
            existing.remove();
        }
    }

    /** Keeps the active button in view when the strip overflows (no scrollIntoView: it scrolls ancestors too). */
    protected revealItem(item: HTMLElement | undefined): void {
        // Only when overflowing (known from the last resize): no forced layout in the click path otherwise.
        if (!item || !this.hasClass('forge-terminal-strip-overflow')) {
            return;
        }
        const left = item.offsetLeft - this.list.offsetLeft;
        const right = left + item.offsetWidth;
        if (left < this.list.scrollLeft) {
            this.list.scrollLeft = left;
        } else if (right > this.list.scrollLeft + this.list.clientWidth) {
            this.list.scrollLeft = right - this.list.clientWidth;
        }
    }

    /** The host sits in a BoxLayout with stretch 0: it is exactly as wide as we tell it. */
    protected syncHostWidth(): void {
        const host = this.host;
        if (!host) {
            return;
        }
        const width = Math.ceil(this.node.offsetWidth);
        this.toggleClass('forge-terminal-strip-overflow', this.list.scrollWidth > this.list.clientWidth + 1);
        if (width === this.hostWidth) {
            return;
        }
        this.hostWidth = width;
        BoxLayout.setSizeBasis(host, width);
        host.node.style.minWidth = `${width}px`;
        host.node.style.maxWidth = `${width}px`;
        host.parent?.fit();
    }

    // ----------------------------------------------------------------------------- events

    protected tabIdOf(event: Event): string | undefined {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${TerminalDom.STRIP_ITEM_CLASS}`) : null;
        return target?.dataset.tabId;
    }

    protected onItemClick(event: MouseEvent): void {
        const tabId = this.tabIdOf(event);
        if (tabId && event.button === 0) {
            this.actions.toggleTab(tabId, event.timeStamp);
        }
    }

    protected onItemAuxClick(event: MouseEvent): void {
        const tabId = this.tabIdOf(event);
        if (tabId && event.button === 1) {
            event.preventDefault();
            this.actions.closeTab(tabId);
        }
    }

    protected onItemContextMenu(event: MouseEvent): void {
        const tabId = this.tabIdOf(event);
        if (tabId) {
            this.openContextMenu(event, tabId);
        }
    }

    protected openContextMenu(event: MouseEvent, tabId: string): void {
        event.preventDefault();
        event.stopPropagation();
        this.contextMenu.render({
            menuPath: TERMINAL_STRIP_CONTEXT_MENU,
            anchor: event,
            args: [tabId],
            includeAnchorArg: false,
            context: event.currentTarget instanceof HTMLElement ? event.currentTarget : this.node
        });
    }
}
