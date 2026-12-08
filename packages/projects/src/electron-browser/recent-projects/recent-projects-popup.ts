import '../../../src/electron-browser/style/recent-projects.css';
import { interfaces } from '@theia/core/shared/inversify';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { MessageService } from '@theia/core/lib/common/message-service';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import URI from '@theia/core/lib/common/uri';
import { ProjectState } from '../../common/projects-protocol.js';
import { matchesProjectQuery, projectAbbreviation, relativeTime, tildePath } from '../../common/recent-format.js';
import { epochOfEvent, ProjectService } from '../project-service.js';

/** Top-left corner of the popup in client px (under the title bar's [+]). */
export interface PopupAnchor {
    readonly x: number;
    readonly y: number;
}

export interface RecentProjectsPopupServices {
    readonly projects: ProjectService;
    readonly container: interfaces.Container;
    openFolder(): void;
    cloneRepository(): void;
}

interface PopupRow {
    readonly kind: 'open' | 'recent';
    readonly id: string;
    readonly name: string;
    readonly root: string;
    readonly color: string;
    readonly state?: ProjectState;
    readonly lastActiveAt: number;
}

/** A click on [+] while the popup is open first closes it (outside mousedown); the click must not reopen it. */
const REOPEN_GUARD_MS = 300;
const VIEWPORT_MARGIN = 8;

let current: RecentProjectsPopup | undefined;
let closedByPointerAt = -Infinity;
let homeDir: Promise<string | undefined> | undefined;

/** Opens the Recent Projects popup, or closes it when it is open. */
export function toggleRecentProjectsPopup(services: RecentProjectsPopupServices, anchor: PopupAnchor | undefined): void {
    if (current) {
        current.close();
        return;
    }
    if (performance.now() - closedByPointerAt < REOPEN_GUARD_MS) {
        return;
    }
    current = new RecentProjectsPopup(services, anchor ?? defaultAnchor());
}

/** Without an anchor (File menu, command palette): under the [+] button if it is there, else top centre. */
function defaultAnchor(): PopupAnchor {
    const button = document.querySelector('.forge-project-add');
    if (button) {
        const rect = button.getBoundingClientRect();
        return { x: rect.left, y: rect.bottom + 4 };
    }
    return { x: Math.max(VIEWPORT_MARGIN, window.innerWidth / 2 - 196), y: 48 };
}

function loadHomeDir(container: interfaces.Container): Promise<string | undefined> {
    homeDir ??= container.get<EnvVariablesServer>(EnvVariablesServer).getHomeDirUri()
        .then(uri => new URI(uri).path.fsPath(), () => undefined);
    return homeDir;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) {
        node.textContent = text;
    }
    return node;
}

function icon(name: string): HTMLElement {
    const node = element('span', `forge-icon forge-icon-${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
}

/**
 * Recent Projects behind [+] (lazy chunk): Open Folder / Clone, search, the open projects then the
 * recent ones, ↑/↓ + Enter, Esc or a click outside closes. The list holds at most the open tabs plus
 * MAX_RECENT_PROJECTS (30) rows, so it is rendered in full: no virtualization needed.
 */
class RecentProjectsPopup {

    protected readonly node = element('div', 'forge-recent-projects');
    protected readonly input = element('input', 'forge-recent-search-input');
    protected readonly list = element('div', 'forge-recent-list');
    protected readonly toDispose = new DisposableCollection();
    protected readonly previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    protected rows: PopupRow[] = [];
    protected selected = 0;
    protected home: string | undefined;

    constructor(protected readonly services: RecentProjectsPopupServices, anchor: PopupAnchor) {
        this.build();
        document.body.appendChild(this.node);
        this.render();
        this.position(anchor);
        this.input.focus();

        loadHomeDir(services.container).then(home => {
            this.home = home;
            if (current === this) {
                this.render();
            }
        });
        this.toDispose.push(services.projects.onDidChange(() => this.render()));
        this.listen(document, 'mousedown', event => {
            if (!this.node.contains(event.target as Node)) {
                closedByPointerAt = performance.now();
                this.close(false);
            }
        }, true);
        // Window capture runs before Theia's keybinding listener (document capture): keys typed here are not shortcuts.
        this.listen(window, 'keydown', event => {
            if (this.node.contains(event.target as Node)) {
                this.onKeyDown(event);
            }
        }, true);
        this.listen(window, 'blur', () => this.close(false));
        this.listen(window, 'resize', () => this.close(false));
    }

    close(restoreFocus = true): void {
        if (current !== this) {
            return;
        }
        current = undefined;
        this.toDispose.dispose();
        this.node.remove();
        if (restoreFocus && this.previousFocus?.isConnected) {
            this.previousFocus.focus();
        }
    }

    protected build(): void {
        this.node.setAttribute('role', 'dialog');
        this.node.setAttribute('aria-label', 'Recent Projects');

        const header = element('div', 'forge-recent-header');
        header.appendChild(element('span', 'forge-recent-title', 'Open Project'));
        const actions = element('div', 'forge-recent-actions');
        actions.appendChild(this.actionButton('project', 'Open Folder…', () => this.services.openFolder()));
        actions.appendChild(this.actionButton('pull', 'Clone Repository…', () => this.services.cloneRepository()));
        header.appendChild(actions);

        const search = element('label', 'forge-recent-search');
        search.appendChild(icon('search'));
        this.input.type = 'text';
        this.input.spellcheck = false;
        this.input.placeholder = 'Search by name or path';
        this.input.setAttribute('aria-label', 'Search projects');
        this.input.setAttribute('aria-controls', 'forge-recent-list');
        search.appendChild(this.input);
        header.appendChild(search);
        this.node.appendChild(header);

        this.list.id = 'forge-recent-list';
        this.list.setAttribute('role', 'listbox');
        this.list.setAttribute('aria-label', 'Projects');
        this.node.appendChild(this.list);

        const footer = element('div', 'forge-recent-footer');
        footer.appendChild(element('span', 'forge-recent-hint', '↵ open in a tab'));
        const cli = element('span', 'forge-recent-cli', 'forge <path>');
        cli.title = 'Open a folder from the terminal';
        footer.appendChild(cli);
        this.node.appendChild(footer);

        this.input.addEventListener('input', () => {
            this.selected = 0;
            this.render();
        });
    }

    protected actionButton(iconName: string, label: string, run: () => void): HTMLButtonElement {
        const button = element('button', 'forge-recent-action');
        button.type = 'button';
        button.appendChild(icon(iconName));
        button.appendChild(document.createTextNode(label));
        button.addEventListener('click', () => {
            this.close();
            run();
        });
        return button;
    }

    protected position(anchor: PopupAnchor): void {
        const rect = this.node.getBoundingClientRect();
        const left = Math.max(VIEWPORT_MARGIN, Math.min(anchor.x, window.innerWidth - rect.width - VIEWPORT_MARGIN));
        const top = Math.max(VIEWPORT_MARGIN, Math.min(anchor.y, window.innerHeight - rect.height - VIEWPORT_MARGIN));
        this.node.style.left = `${left}px`;
        this.node.style.top = `${top}px`;
    }

    protected collectRows(): PopupRow[] {
        const snapshot = this.services.projects.snapshot;
        if (!snapshot) {
            return [];
        }
        const openRoots = new Set(snapshot.projects.map(project => project.root));
        const rows: PopupRow[] = [
            // A welcome tab (no folder yet) is not a project to switch to from here.
            ...snapshot.projects.filter(project => project.root).map(project => ({
                kind: 'open' as const, id: project.id, name: project.name, root: project.root,
                color: project.color, state: project.state, lastActiveAt: project.lastActiveAt
            })),
            ...snapshot.recent.filter(project => !openRoots.has(project.root)).map(project => ({
                kind: 'recent' as const, id: project.id, name: project.name, root: project.root,
                color: project.color, lastActiveAt: project.lastActiveAt
            }))
        ];
        const query = this.input.value;
        return rows.filter(row => matchesProjectQuery(query, row.name, row.root, this.home));
    }

    protected render(): void {
        this.rows = this.collectRows();
        this.selected = Math.max(0, Math.min(this.selected, this.rows.length - 1));
        this.list.replaceChildren();
        if (this.rows.length === 0) {
            const empty = this.input.value.trim() ? 'No matching projects' : 'No recent projects';
            this.list.appendChild(element('div', 'forge-recent-empty', empty));
            this.input.removeAttribute('aria-activedescendant');
            return;
        }
        const now = Date.now();
        this.rows.forEach((row, index) => this.list.appendChild(this.renderRow(row, index, now)));
        this.updateSelection(false);
    }

    protected renderRow(row: PopupRow, index: number, now: number): HTMLElement {
        const node = element('div', 'forge-recent-row');
        node.id = `forge-recent-row-${index}`;
        node.setAttribute('role', 'option');
        node.dataset.kind = row.kind;
        node.dataset.root = row.root;
        if (row.kind === 'open') {
            node.dataset.projectId = row.id;
        }
        node.title = row.root;

        const avatar = element('span', 'forge-recent-avatar', projectAbbreviation(row.name));
        avatar.style.backgroundColor = `var(${row.color})`;
        avatar.setAttribute('aria-hidden', 'true');
        node.appendChild(avatar);

        const text = element('span', 'forge-recent-text');
        const line = element('span', 'forge-recent-line');
        line.appendChild(element('span', 'forge-recent-name', row.name));
        if (row.state) {
            const sleeping = row.state === 'hibernated';
            const tag = element('span', 'forge-recent-tag', sleeping ? 'sleeping' : 'open');
            tag.dataset.tag = sleeping ? 'sleeping' : 'open';
            line.appendChild(tag);
        }
        text.appendChild(line);
        text.appendChild(element('span', 'forge-recent-path', tildePath(row.root, this.home)));
        node.appendChild(text);

        const awake = row.state === 'active' || row.state === 'warm';
        node.appendChild(element('span', 'forge-recent-when', awake ? 'now' : relativeTime(row.lastActiveAt, now)));

        if (row.kind === 'recent') {
            const remove = element('button', 'forge-recent-remove');
            remove.type = 'button';
            remove.title = 'Remove from Recent Projects';
            remove.setAttribute('aria-label', `Remove ${row.name} from Recent Projects`);
            remove.appendChild(icon('close'));
            remove.addEventListener('mousedown', event => event.preventDefault());
            remove.addEventListener('click', event => {
                event.stopPropagation();
                this.services.projects.removeRecent(row.root).catch(error => console.error('Forge: could not remove the recent project', error));
                this.input.focus();
            });
            node.appendChild(remove);
        }

        // Keep the focus in the search field.
        node.addEventListener('mousedown', event => event.preventDefault());
        node.addEventListener('mousemove', () => {
            if (this.selected !== index) {
                this.selected = index;
                this.updateSelection(false);
            }
        });
        node.addEventListener('click', event => this.open(row, event));
        return node;
    }

    protected updateSelection(reveal: boolean): void {
        Array.from(this.list.children).forEach((child, index) => {
            const selected = index === this.selected;
            child.classList.toggle('forge-selected', selected);
            child.setAttribute('aria-selected', String(selected));
            if (selected && reveal) {
                child.scrollIntoView({ block: 'nearest' });
            }
        });
        if (this.rows.length > 0) {
            this.input.setAttribute('aria-activedescendant', `forge-recent-row-${this.selected}`);
        }
    }

    protected onKeyDown(event: KeyboardEvent): void {
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp': {
                event.preventDefault();
                if (this.rows.length > 0) {
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    this.selected = (this.selected + step + this.rows.length) % this.rows.length;
                    this.updateSelection(true);
                }
                break;
            }
            case 'Enter': {
                event.preventDefault();
                const row = this.rows[this.selected];
                if (row) {
                    this.open(row, event);
                }
                break;
            }
            case 'Escape':
                event.preventDefault();
                event.stopPropagation();
                this.close();
                break;
        }
        // Keys typed into the popup are not shortcuts of the workbench.
        event.stopPropagation();
    }

    protected open(row: PopupRow, event: Event): void {
        const startedAt = epochOfEvent(event);
        const projects = this.services.projects;
        this.close();
        if (row.kind === 'open') {
            if (row.id !== projects.snapshot?.activeId) {
                projects.activate(row.id, startedAt).catch(error => console.error('Forge: could not activate the project', error));
            }
            return;
        }
        projects.open(row.root, { startedAt }).then(id => {
            if (!id) {
                this.services.container.get(MessageService).warn(`Folder not found: ${row.root}`);
            }
        }, error => console.error('Forge: could not open the project', error));
    }

    protected listen<K extends keyof WindowEventMap>(target: Window, type: K, listener: (event: WindowEventMap[K]) => void, capture?: boolean): void;
    protected listen<K extends keyof DocumentEventMap>(target: Document, type: K, listener: (event: DocumentEventMap[K]) => void, capture?: boolean): void;
    protected listen(target: EventTarget, type: string, listener: (event: Event) => void, capture = false): void {
        target.addEventListener(type, listener, capture);
        this.toDispose.push(Disposable.create(() => target.removeEventListener(type, listener, capture)));
    }
}
