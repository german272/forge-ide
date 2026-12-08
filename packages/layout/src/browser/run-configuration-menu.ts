import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import type { Event as TheiaEvent } from '@theia/core/lib/common/event';
import type { RunConfiguration } from '../common/run-group.js';
import { filterConfigurations, groupConfigurations, isRedundantDetail, moveActive, resolveActive, RunMenuMove } from '../common/run-menu.js';

/** What the dropdown needs from the run group (RunConfigurationController adapts the provider). */
export interface RunMenuHost {
    readonly configurations: readonly RunConfiguration[];
    readonly selectedId: string | undefined;
    readonly onDidChange: TheiaEvent<void>;
    select(id: string): void;
    run(id: string, restart: boolean): void;
    stop(id: string): void;
    togglePinned(id: string): void;
}

export const RUN_MENU_ID = 'forge-run-menu';
const ITEM_CLASS = 'forge-run-menu-item';
const ACTIVE_CLASS = 'forge-run-menu-item-active';
const ANCHOR_OPEN_CLASS = 'forge-run-config-open';
const STATE_GLYPHS = { running: '◉', error: '✕' } as const;
const GAP_PX = 4;
const MIN_WIDTH_PX = 280;

const KEY_MOVES: Readonly<Record<string, RunMenuMove>> = { ArrowDown: 'down', ArrowUp: 'up', Home: 'home', End: 'end' };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

function actionButton(className: string, icon: string, title: string): HTMLButtonElement {
    const button = element('button', `forge-run-menu-action ${className}`);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.tabIndex = -1;
    button.append(element('span', icon));
    return button;
}

/**
 * The run configuration dropdown under the [config ▾] button: rows grouped by source (pinned
 * first) with a ▶ per row; click a row to select it, ▶ to run it. Typing filters, ↑/↓ move,
 * Enter selects, Cmd/Ctrl+Enter runs, Esc closes. A handful of rows (project scripts), so the
 * list is plain DOM, not virtualized; it scrolls past 60% of the window height.
 */
export class RunConfigurationMenu implements Disposable {

    protected readonly node = element('div', 'forge-run-menu');
    protected readonly filterNode = element('div', 'forge-run-menu-filter');
    protected readonly listNode = element('div', 'forge-run-menu-list');
    protected readonly toDispose = new DisposableCollection();
    protected readonly previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    protected query = '';
    protected activeId: string | undefined;
    protected visibleIds: string[] = [];
    protected disposed = false;

    constructor(protected readonly anchor: HTMLElement, protected readonly host: RunMenuHost, protected readonly onClose: () => void) {
        this.node.id = RUN_MENU_ID;
        this.node.tabIndex = -1;
        this.node.setAttribute('role', 'listbox');
        this.node.setAttribute('aria-label', 'Run configurations');
        this.filterNode.hidden = true;
        this.node.append(this.filterNode, this.listNode);
        document.body.append(this.node);
        anchor.classList.add(ANCHOR_OPEN_CLASS);
        anchor.setAttribute('aria-expanded', 'true');

        this.activeId = host.selectedId;
        this.render();
        this.position();
        this.node.focus();

        this.listen(this.node, 'keydown', event => this.onKeyDown(event));
        this.listen(this.listNode, 'click', event => this.onClick(event));
        this.listen(this.listNode, 'mousemove', event => this.onMouseMove(event));
        // Capture: close before anything else handles the press; a press on the anchor only closes.
        this.listen(document, 'mousedown', event => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && !this.node.contains(target)) {
                if (this.anchor.contains(target)) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.anchorPressed = true;
                }
                this.dispose();
            }
        }, true);
        this.listen(window, 'blur', () => this.dispose());
        this.listen(window, 'resize', () => this.dispose());
        this.toDispose.push(host.onDidChange(() => this.render()));
    }

    /** Set when the press that closed the menu was on the anchor, so its click does not reopen it. */
    anchorPressed = false;

    get isDisposed(): boolean {
        return this.disposed;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.toDispose.dispose();
        this.node.remove();
        this.anchor.classList.remove(ANCHOR_OPEN_CLASS);
        this.anchor.setAttribute('aria-expanded', 'false');
        if (document.activeElement === document.body || document.activeElement === null) {
            this.previousFocus?.focus();
        }
        this.onClose();
    }

    protected listen<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, listener: (event: HTMLElementEventMap[K]) => void): void;
    protected listen<K extends keyof DocumentEventMap>(target: Document, type: K, listener: (event: DocumentEventMap[K]) => void, capture: boolean): void;
    protected listen<K extends keyof WindowEventMap>(target: Window, type: K, listener: (event: WindowEventMap[K]) => void): void;
    protected listen(target: EventTarget, type: string, listener: (event: never) => void, capture = false): void {
        const handler = listener as unknown as EventListener;
        target.addEventListener(type, handler, capture);
        this.toDispose.push(Disposable.create(() => target.removeEventListener(type, handler, capture)));
    }

    // ------------------------------------------------------------------ rendering

    protected render(): void {
        const configurations = filterConfigurations(this.host.configurations, this.query);
        const groups = groupConfigurations(configurations);
        this.visibleIds = groups.flatMap(group => group.items.map(item => item.id));
        // While filtering the first match is active (unless the user moved); otherwise the selected row.
        this.activeId = this.query && this.activeId === undefined
            ? this.visibleIds[0]
            : resolveActive(this.visibleIds, this.activeId, this.host.selectedId);
        const selectedId = this.host.selectedId;

        this.filterNode.hidden = this.query.length === 0;
        this.filterNode.textContent = this.query;
        const rows: HTMLElement[] = [];
        for (const group of groups) {
            rows.push(element('div', 'forge-run-menu-group', group.title));
            for (const item of group.items) {
                rows.push(this.renderItem(item, item.id === selectedId));
            }
        }
        if (rows.length === 0) {
            rows.push(element('div', 'forge-run-menu-empty', 'Nothing found'));
        }
        this.listNode.replaceChildren(...rows);
        this.updateActive(false);
    }

    protected renderItem(item: RunConfiguration, selected: boolean): HTMLElement {
        const row = element('div', ITEM_CLASS);
        row.dataset.configurationId = item.id;
        row.dataset.label = item.label;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(selected));
        row.title = item.detail ? `${item.label}: ${item.detail}` : item.label;
        const state = item.running ? 'running' : item.failed ? 'error' : 'idle';
        row.dataset.state = state;
        row.classList.toggle('forge-run-menu-item-selected', selected);

        // One ▶ per row, in front: it runs the script. A running script shows ◉ there instead,
        // with Restart / Stop on the right; a failed one keeps ▶ and gets a red ✕ after its name.
        const lead = item.running
            ? element('span', 'forge-run-menu-icon forge-run-menu-state', STATE_GLYPHS.running)
            : actionButton('forge-run-menu-icon forge-run-menu-run', 'forge-icon forge-icon-run', `Run '${item.label}' (Shift+Click: restart)`);
        const label = element('span', 'forge-run-menu-label', item.label);
        const parts: HTMLElement[] = [lead, label];
        if (item.failed && !item.running) {
            const failed = element('span', 'forge-run-menu-state forge-run-menu-failed', STATE_GLYPHS.error);
            failed.title = 'The last run failed';
            parts.push(failed);
        }
        if (item.detail && !isRedundantDetail(item.label, item.detail)) {
            parts.push(element('span', 'forge-run-menu-detail', item.detail));
        } else {
            parts.push(element('span', 'forge-run-menu-detail'));
        }
        const actions = element('span', 'forge-run-menu-actions');
        if (item.running) {
            actions.append(
                actionButton('forge-run-menu-restart', 'codicon codicon-debug-restart', `Restart '${item.label}'`),
                actionButton('forge-run-menu-stop', 'forge-icon forge-icon-stop', `Stop '${item.label}'`));
        }
        const pin = actionButton('forge-run-menu-pin', item.pinned ? 'codicon codicon-pinned' : 'codicon codicon-pin', item.pinned ? 'Unpin' : 'Pin to the top');
        pin.classList.toggle('forge-run-menu-pinned', item.pinned);
        actions.append(pin);
        const check = element('span', selected ? 'forge-run-menu-check codicon codicon-check' : 'forge-run-menu-check');
        check.setAttribute('aria-hidden', 'true');
        row.append(check, ...parts, actions);
        return row;
    }

    protected updateActive(scroll: boolean): void {
        for (const row of Array.from(this.listNode.querySelectorAll<HTMLElement>(`.${ITEM_CLASS}`))) {
            const active = row.dataset.configurationId === this.activeId;
            row.classList.toggle(ACTIVE_CLASS, active);
            if (active && scroll) {
                row.scrollIntoView({ block: 'nearest' });
            }
        }
    }

    /** Under the anchor, left-aligned with it, kept inside the window. */
    protected position(): void {
        const rect = this.anchor.getBoundingClientRect();
        this.node.style.minWidth = `${Math.max(rect.width, MIN_WIDTH_PX)}px`;
        this.node.style.top = `${rect.bottom + GAP_PX}px`;
        const width = this.node.getBoundingClientRect().width;
        const left = Math.min(rect.left, window.innerWidth - width - GAP_PX * 2);
        this.node.style.left = `${Math.max(GAP_PX * 2, left)}px`;
    }

    // ------------------------------------------------------------------ input

    protected itemOf(event: Event): string | undefined {
        const row = event.target instanceof Element ? event.target.closest<HTMLElement>(`.${ITEM_CLASS}`) : null;
        return row?.dataset.configurationId;
    }

    protected onMouseMove(event: MouseEvent): void {
        const id = this.itemOf(event);
        if (id !== undefined && id !== this.activeId) {
            this.activeId = id;
            this.updateActive(false);
        }
    }

    protected onClick(event: MouseEvent): void {
        const id = this.itemOf(event);
        if (id === undefined) {
            return;
        }
        const action = event.target instanceof Element ? event.target.closest('.forge-run-menu-action') : null;
        if (action?.classList.contains('forge-run-menu-pin')) {
            this.host.togglePinned(id);
            this.node.focus();
        } else if (action?.classList.contains('forge-run-menu-stop')) {
            this.host.stop(id);
            this.node.focus();
        } else if (action?.classList.contains('forge-run-menu-restart')) {
            this.runAndClose(id, true);
        } else if (action?.classList.contains('forge-run-menu-run')) {
            this.runAndClose(id, event.shiftKey);
        } else {
            this.host.select(id);
            this.dispose();
        }
    }

    protected runAndClose(id: string, restart: boolean): void {
        this.dispose();
        this.host.run(id, restart);
    }

    protected onKeyDown(event: KeyboardEvent): void {
        const move = KEY_MOVES[event.key];
        let handled = true;
        if (move) {
            this.activeId = moveActive(this.visibleIds, this.activeId, move);
            this.updateActive(true);
        } else if (event.key === 'Enter') {
            const id = this.activeId;
            if (id !== undefined && (event.metaKey || event.ctrlKey)) {
                this.runAndClose(id, event.shiftKey);
            } else if (id !== undefined) {
                this.host.select(id);
                this.dispose();
            }
        } else if (event.key === 'Escape') {
            if (this.query) {
                this.setQuery('');
            } else {
                this.dispose();
            }
        } else if (event.key === 'Backspace') {
            this.setQuery(this.query.slice(0, -1));
        } else if (event.key === 'Tab') {
            this.dispose();
            handled = false;
        } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
            this.setQuery(this.query + event.key);
        } else {
            handled = false;
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    protected setQuery(query: string): void {
        if (query !== this.query) {
            this.query = query;
            this.activeId = undefined;
            this.render();
        }
    }
}
