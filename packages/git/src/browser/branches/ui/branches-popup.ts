import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitBranches, GitRef, GitRepository } from '../../../common/git-protocol.js';
import {
    aheadBehindText, BranchAction, BranchActionId, branchActions, buildPopupRows, fetchFooterText, initialSelection,
    isSelectableRow, moveSelection, PopupActionId, PopupRow, rowKey
} from '../branch-model.js';
import type { OpenPopupOptions } from '../branches-api.js';
import { BranchOperations } from './branch-operations.js';
import { button, codicon, element, icon, listen, positionPopup, themePx } from './dom.js';
import { BranchesServices } from './services.js';
import { VirtualRows } from './virtual-rows.js';

const ROW_ACTIVE = 'forge-branches-row-active';
const ITEM_ACTIVE = 'forge-branch-action-active';
const RELOAD_DEBOUNCE_MS = 150;
const FOOTER_TICK_MS = 30_000;
const GAP_PX = 4;

/**
 * The branches popup (Ctrl+Shift+`, the title bar button, the status bar item; mockup
 * docs/design/Popups.dc.html): search + Fetch, New Branch… / Checkout Tag or Revision…, Recent / Local /
 * Remote groups with ahead/behind (virtualized), a submenu per branch, «Fetched 2 min ago · auto every
 * 10 min» and «Pull ↓N» at the bottom. Focus stays in the search field: ↑/↓ move, Enter / → open the
 * submenu (or run an action), ← / Esc close the submenu, Esc closes the popup.
 */
export class BranchesPopup implements Disposable {

    readonly node = element('div', 'forge-branches-popup');
    protected readonly input = element('input', 'forge-branches-search');
    protected readonly fetchButton = button('forge-branches-fetch', '', 'git fetch --all --prune');
    protected readonly footerText = element('span', 'forge-branches-fetch-info');
    protected readonly pullButton = button('forge-branches-pull', '');
    protected readonly repoSelect = element('select', 'forge-branches-repo');
    protected readonly list: VirtualRows;
    protected readonly toDispose = new DisposableCollection();
    protected readonly previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;

    protected repo: GitRepository;
    protected branches: GitBranches | undefined;
    protected loadError: string | undefined;
    protected rows: PopupRow[] = [];
    protected selected = -1;
    protected submenu: BranchSubmenu | undefined;
    protected reloadTimer: number | undefined;
    protected loadGeneration = 0;
    protected fetching = false;
    protected disposed = false;
    /** Set when the press that closed the popup was on the anchor (its click must not reopen it). */
    anchorPressed = false;

    constructor(
        protected readonly services: BranchesServices,
        protected readonly operations: BranchOperations,
        protected readonly options: OpenPopupOptions,
        protected readonly onClose: (popup: BranchesPopup) => void
    ) {
        const repo = services.repository(options.repo) ?? services.repositories.primary ?? services.repositories.repositories[0];
        if (!repo) {
            throw new Error('The project has no git repository');
        }
        this.repo = repo;
        this.list = new VirtualRows({
            className: 'forge-branches-list',
            rowHeight: themePx('--forge-row-height', 24),
            renderRow: index => this.renderRow(index),
            role: 'listbox',
            ariaLabel: 'Branches'
        });
        this.toDispose.push(this.list);
        this.build();
        document.body.append(this.node);
        this.markAnchor(true);
        this.render();
        this.input.focus();
        this.subscribe();
        this.load();
    }

    get isDisposed(): boolean {
        return this.disposed;
    }

    get anchor(): HTMLElement | undefined {
        return this.options.anchor;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        window.clearTimeout(this.reloadTimer);
        this.closeSubmenu();
        this.toDispose.dispose();
        this.node.remove();
        this.markAnchor(false);
        if (document.activeElement === document.body || document.activeElement === null) {
            this.previousFocus?.focus();
        }
        this.onClose(this);
    }

    // ------------------------------------------------------------------ structure

    protected build(): void {
        this.node.setAttribute('role', 'dialog');
        this.node.setAttribute('aria-label', `Branches of ${this.repo.name}`);
        this.node.tabIndex = -1;

        const repositories = this.services.repositories.repositories;
        if (repositories.length > 1) {
            const row = element('div', 'forge-branches-repos');
            this.repoSelect.setAttribute('aria-label', 'Repository');
            for (const repo of repositories) {
                const option = element('option', undefined, repo.name);
                option.value = repo.root;
                option.selected = repo.root === this.repo.root;
                this.repoSelect.append(option);
            }
            listen(this.toDispose, this.repoSelect, 'change', () => this.selectRepository(this.repoSelect.value));
            row.append(icon('git-log'), this.repoSelect);
            this.node.append(row);
        }

        const header = element('div', 'forge-branches-header');
        const search = element('label', 'forge-branches-search-box');
        this.input.type = 'text';
        this.input.placeholder = 'Search branches';
        this.input.spellcheck = false;
        this.input.setAttribute('aria-label', 'Search branches');
        search.append(icon('search'), this.input);
        this.fetchButton.append(icon('fetch'), element('span', undefined, 'Fetch'));
        header.append(search, this.fetchButton);

        const footer = element('div', 'forge-branches-footer');
        footer.append(this.footerText, this.pullButton);

        this.node.append(header, this.list.node, footer);

        listen(this.toDispose, this.input, 'input', () => this.onQuery());
        listen(this.toDispose, this.node, 'keydown', event => this.onKeyDown(event));
        listen(this.toDispose, this.list.node, 'mousemove', event => this.onMouseMove(event));
        listen(this.toDispose, this.list.node, 'click', event => this.onClick(event));
        // Keep the focus (and the caret) in the search field while clicking rows.
        listen(this.toDispose, this.list.node, 'mousedown', event => event.preventDefault());
        listen(this.toDispose, this.fetchButton, 'click', () => this.fetch());
        listen(this.toDispose, this.pullButton, 'click', () => this.pull());
        // Capture: close before anything else handles the press; a press on the anchor only closes.
        listen(this.toDispose, document, 'mousedown', event => {
            const target = event.target instanceof Node ? event.target : null;
            if (!target || this.node.contains(target) || this.submenu?.node.contains(target)) {
                return;
            }
            if (this.options.anchor?.contains(target)) {
                event.preventDefault();
                event.stopPropagation();
                this.anchorPressed = true;
            }
            this.dispose();
        }, true);
        listen(this.toDispose, window, 'blur', () => this.dispose());
        listen(this.toDispose, window, 'resize', () => this.dispose());
        const tick = window.setInterval(() => this.renderFooter(), FOOTER_TICK_MS);
        this.toDispose.push(Disposable.create(() => window.clearInterval(tick)));
    }

    protected markAnchor(open: boolean): void {
        const anchor = this.options.anchor;
        if (!anchor) {
            return;
        }
        anchor.setAttribute('aria-expanded', String(open));
        if (anchor.classList.contains('forge-title-branch')) {
            anchor.classList.toggle('forge-title-branch-open', open);
        }
    }

    protected subscribe(): void {
        const repositories = this.services.repositories;
        this.toDispose.push(repositories.onDidChangeRefs(repo => {
            if (repo === this.repo.root) {
                this.scheduleReload();
            }
        }));
        this.toDispose.push(repositories.onDidChangeStatus(status => {
            if (status.repo === this.repo.root) {
                this.scheduleReload();
            }
        }));
        this.toDispose.push(repositories.onDidChangeFetchInfo(info => {
            if (info.repo === this.repo.root) {
                this.renderFooter();
            }
        }));
        this.toDispose.push(repositories.onDidChangeRepositories(() => {
            if (!repositories.repositories.some(repo => repo.root === this.repo.root)) {
                this.dispose();
            }
        }));
    }

    protected selectRepository(root: string): void {
        const repo = this.services.repository(root);
        if (!repo || repo.root === this.repo.root) {
            return;
        }
        this.repo = repo;
        this.node.setAttribute('aria-label', `Branches of ${repo.name}`);
        this.branches = undefined;
        this.closeSubmenu();
        this.render();
        this.load();
        this.input.focus();
    }

    // ------------------------------------------------------------------ data

    protected scheduleReload(): void {
        window.clearTimeout(this.reloadTimer);
        this.reloadTimer = window.setTimeout(() => this.load(), RELOAD_DEBOUNCE_MS);
    }

    protected load(): void {
        const generation = ++this.loadGeneration;
        const repo = this.repo.root;
        this.services.server.getBranches(repo).then(branches => {
            if (this.disposed || generation !== this.loadGeneration) {
                return;
            }
            this.branches = branches;
            this.loadError = undefined;
            this.render();
        }, error => {
            if (this.disposed || generation !== this.loadGeneration) {
                return;
            }
            this.loadError = error instanceof Error ? error.message : String(error);
            this.render();
        });
        if (!this.services.repositories.getFetchInfo(repo)) {
            this.services.server.getFetchInfo(repo).then(() => this.renderFooter(), () => undefined);
        }
    }

    protected get localNames(): string[] {
        return this.branches?.local.map(ref => ref.name) ?? [];
    }

    // ------------------------------------------------------------------ rendering

    protected render(): void {
        const previous = this.rows[this.selected];
        const previousKey = previous ? rowKey(previous) : undefined;
        const query = this.input.value;
        if (this.branches) {
            this.rows = buildPopupRows(this.branches, query);
        } else {
            const placeholder: PopupRow = { kind: 'empty', label: this.loadError ? `Cannot list branches: ${this.loadError}` : 'Loading branches…' };
            this.rows = query.trim() ? [placeholder] : [...buildPopupRows({ repo: this.repo.root, current: undefined, recent: [], local: [], remote: [] }, ''), placeholder];
        }
        const kept = previousKey === undefined ? -1 : this.rows.findIndex(row => rowKey(row) === previousKey);
        this.selected = kept >= 0 ? kept : initialSelection(this.rows, query.trim().length > 0);
        this.list.setCount(this.rows.length);
        this.list.scrollToIndex(this.selected);
        this.renderFooter();
        positionPopup(this.node, this.options.anchor, GAP_PX);
        if (this.submenu) {
            const row = this.rows[this.submenu.rowIndex];
            if (!row || row.kind !== 'branch' || rowKey(row) !== this.submenu.key) {
                this.closeSubmenu();
            }
        }
    }

    protected renderRow(index: number): HTMLElement {
        const row = this.rows[index];
        if (!row) {
            return element('div');
        }
        let node: HTMLElement;
        switch (row.kind) {
            case 'action':
                node = this.renderAction(row.id, row.label, row.hint);
                break;
            case 'header':
                node = element('div', 'forge-branches-group', row.label);
                node.setAttribute('role', 'presentation');
                break;
            case 'branch':
                node = this.renderBranch(row.ref, row.current, row.group);
                break;
            default:
                node = element('div', 'forge-branches-empty', row.label);
        }
        if (index === this.selected) {
            node.classList.add(ROW_ACTIVE);
            node.setAttribute('aria-selected', 'true');
        }
        if (this.submenu?.rowIndex === index) {
            node.classList.add('forge-branches-row-open');
        }
        return node;
    }

    protected renderAction(id: PopupActionId, label: string, hint: string | undefined): HTMLElement {
        const node = element('div', `forge-branches-row forge-branches-action ${id === 'new-branch' ? 'forge-branches-new-branch' : 'forge-branches-checkout-revision'}`);
        node.setAttribute('role', 'option');
        node.dataset.action = id;
        node.append(id === 'new-branch' ? icon('plus', 'forge-branches-row-icon') : codicon('tag', 'forge-branches-row-icon'), element('span', 'forge-branches-row-name', label));
        if (hint) {
            node.append(element('span', 'forge-branches-row-hint', hint));
        }
        return node;
    }

    protected renderBranch(ref: GitRef, current: boolean, group: 'recent' | 'local' | 'remote'): HTMLElement {
        const node = element('div', 'forge-branches-row forge-branch-row');
        node.setAttribute('role', 'option');
        node.dataset.branch = ref.name;
        // Recent rows repeat local branches: their own type keeps `[data-type=local]` unique per branch.
        node.dataset.type = group === 'recent' ? 'recent' : ref.type;
        node.dataset.group = group;
        if (current) {
            node.classList.add('forge-branch-current');
            node.setAttribute('aria-current', 'true');
        }
        node.title = ref.upstream ? `${ref.name} → ${ref.upstream}${ref.upstreamGone ? ' (gone)' : ''}` : ref.name;
        const sync = ref.upstreamGone ? 'gone' : aheadBehindText(ref.ahead, ref.behind);
        node.append(
            icon('branch', 'forge-branches-row-icon'),
            element('span', 'forge-branches-row-name', ref.name),
            element('span', 'forge-branches-row-sync', sync),
            icon('chevron-right', 'forge-branches-row-more')
        );
        return node;
    }

    protected renderFooter(): void {
        if (this.disposed) {
            return;
        }
        const info = this.services.repositories.getFetchInfo(this.repo.root);
        const running = this.fetching || !!info?.running;
        this.footerText.textContent = fetchFooterText(running ? { repo: this.repo.root, running: true, lastFetchAt: info?.lastFetchAt } : info,
            this.services.autoFetchMinutes, Date.now());
        this.fetchButton.disabled = running;
        this.fetchButton.classList.toggle('forge-branches-fetching', running);

        const status = this.services.repositories.getStatus(this.repo.root);
        const branch = status?.branch;
        const behind = branch?.behind ?? 0;
        const canPull = !!branch && !branch.detached && !!branch.upstream;
        this.pullButton.replaceChildren(icon('pull'), element('span', undefined, behind > 0 ? `Pull ↓${behind}` : 'Pull'));
        this.pullButton.disabled = !canPull;
        this.pullButton.title = canPull
            ? `Pull '${branch?.upstream}' into '${branch?.head}' (${this.services.pullMode})`
            : branch?.detached ? 'HEAD is detached' : 'The current branch has no upstream';
    }

    protected updateSelection(index: number, scroll: boolean): void {
        if (index === this.selected) {
            return;
        }
        this.list.rowElement(this.selected)?.classList.remove(ROW_ACTIVE);
        this.list.rowElement(this.selected)?.removeAttribute('aria-selected');
        this.selected = index;
        const node = this.list.rowElement(index);
        node?.classList.add(ROW_ACTIVE);
        node?.setAttribute('aria-selected', 'true');
        if (scroll) {
            this.list.scrollToIndex(index);
        }
    }

    // ------------------------------------------------------------------ input

    protected onQuery(): void {
        this.closeSubmenu();
        this.selected = -1;
        this.render();
    }

    protected rowIndexOf(event: Event): number {
        const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-index]') : null;
        return target ? Number(target.dataset.index) : -1;
    }

    protected onMouseMove(event: MouseEvent): void {
        const index = this.rowIndexOf(event);
        if (index >= 0 && isSelectableRow(this.rows[index]) && !this.submenu) {
            this.updateSelection(index, false);
        }
    }

    protected onClick(event: MouseEvent): void {
        const index = this.rowIndexOf(event);
        if (index < 0 || !isSelectableRow(this.rows[index])) {
            return;
        }
        this.updateSelection(index, false);
        this.activate(index);
        this.input.focus();
    }

    protected onKeyDown(event: KeyboardEvent): void {
        if (event.altKey && event.shiftKey && event.code === 'KeyN') {
            event.preventDefault();
            this.runPopupAction('new-branch');
            return;
        }
        const submenu = this.submenu;
        let handled = true;
        switch (event.key) {
            case 'ArrowDown':
            case 'ArrowUp': {
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                if (submenu) {
                    submenu.move(delta);
                } else {
                    this.updateSelection(moveSelection(this.rows, this.selected, delta), true);
                }
                break;
            }
            case 'ArrowRight':
                if (!submenu && this.input.selectionStart === this.input.value.length && this.rows[this.selected]?.kind === 'branch') {
                    this.openSubmenu(this.selected);
                } else {
                    handled = false;
                }
                break;
            case 'ArrowLeft':
                if (submenu) {
                    this.closeSubmenu();
                } else {
                    handled = false;
                }
                break;
            case 'Enter':
                if (submenu) {
                    submenu.runActive();
                } else {
                    this.activate(this.selected);
                }
                break;
            case 'Escape':
                if (submenu) {
                    this.closeSubmenu();
                } else {
                    this.dispose();
                }
                break;
            default:
                handled = false;
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    protected activate(index: number): void {
        const row = this.rows[index];
        if (!row) {
            return;
        }
        if (row.kind === 'action') {
            this.runPopupAction(row.id);
        } else if (row.kind === 'branch') {
            if (this.submenu?.rowIndex === index) {
                this.closeSubmenu();
            } else {
                this.openSubmenu(index);
            }
        }
    }

    // ------------------------------------------------------------------ submenu

    protected openSubmenu(index: number): void {
        const row = this.rows[index];
        if (!row || row.kind !== 'branch') {
            return;
        }
        this.closeSubmenu();
        this.list.scrollToIndex(index);
        const anchor = this.list.rowElement(index);
        if (!anchor) {
            return;
        }
        const actions = branchActions(row.ref, this.branches?.current);
        this.submenu = new BranchSubmenu(index, rowKey(row), row.ref, actions, anchor, id => this.runBranchAction(id, row.ref));
        anchor.classList.add('forge-branches-row-open');
    }

    protected closeSubmenu(): void {
        const submenu = this.submenu;
        if (submenu) {
            this.submenu = undefined;
            this.list.rowElement(submenu.rowIndex)?.classList.remove('forge-branches-row-open');
            submenu.dispose();
        }
    }

    // ------------------------------------------------------------------ actions

    protected runPopupAction(id: PopupActionId): void {
        const repo = this.repo.root;
        const names = this.branches ? this.localNames : undefined;
        this.dispose();
        const task = id === 'new-branch' ? this.operations.newBranch(repo, undefined, names) : this.operations.checkoutRevision(repo);
        task.catch(error => console.error(`Forge: branches popup action '${id}' failed`, error));
    }

    protected runBranchAction(id: BranchActionId, ref: GitRef): void {
        const repo = this.repo.root;
        const names = this.branches ? this.localNames : undefined;
        const ops = this.operations;
        this.dispose();
        let task: Promise<void>;
        switch (id) {
            case 'checkout': task = ops.checkout(repo, ref); break;
            case 'new-branch-from': task = ops.newBranch(repo, ref, names); break;
            case 'compare': task = ops.compare(repo, ref); break;
            case 'diff-working': task = ops.diffWithWorkingTree(repo, ref); break;
            case 'rebase': task = ops.rebase(repo, ref); break;
            case 'merge': task = ops.merge(repo, ref); break;
            case 'pull': task = ops.pullWithDialog(repo, ref.type === 'remote' ? ref : undefined); break;
            case 'push': task = ops.push(repo, ref.name); break;
            case 'rename': task = ops.rename(repo, ref, names); break;
            case 'delete': task = ops.delete(repo, ref); break;
        }
        task.catch(error => console.error(`Forge: branch action '${id}' failed`, error));
    }

    protected fetch(): void {
        if (this.fetching) {
            return;
        }
        this.fetching = true;
        this.renderFooter();
        this.operations.fetch([this.repo]).finally(() => {
            this.fetching = false;
            this.renderFooter();
            this.scheduleReload();
            if (!this.disposed) {
                this.input.focus();
            }
        });
    }

    protected pull(): void {
        const repo = this.repo.root;
        const behind = this.services.repositories.getStatus(repo)?.branch.behind;
        const mode = this.services.pullMode;
        this.dispose();
        this.operations.pull(repo, mode, undefined, undefined, behind).catch(error => console.error('Forge: pull failed', error));
    }
}

/** The actions of one branch, right of its row (left when there is no room). */
class BranchSubmenu implements Disposable {

    readonly node = element('div', 'forge-branch-submenu');
    protected active = 0;
    protected readonly toDispose = new DisposableCollection();

    constructor(
        readonly rowIndex: number,
        readonly key: string,
        readonly ref: GitRef,
        protected readonly actions: readonly BranchAction[],
        anchor: HTMLElement,
        protected readonly run: (id: BranchActionId) => void
    ) {
        this.node.setAttribute('role', 'menu');
        this.node.setAttribute('aria-label', `Actions of ${ref.name}`);
        actions.forEach((action, index) => {
            if (action.separatorBefore && index > 0) {
                this.node.append(element('div', 'forge-branch-submenu-separator'));
            }
            const item = element('div', `forge-branch-action${action.danger ? ' forge-branch-action-danger' : ''}`, action.label);
            item.setAttribute('role', 'menuitem');
            item.dataset.action = action.id;
            item.dataset.index = String(index);
            this.node.append(item);
        });
        document.body.append(this.node);
        this.position(anchor);
        this.highlight();
        listen(this.toDispose, this.node, 'mousemove', event => {
            const index = this.indexOf(event);
            if (index >= 0 && index !== this.active) {
                this.active = index;
                this.highlight();
            }
        });
        listen(this.toDispose, this.node, 'mousedown', event => event.preventDefault());
        listen(this.toDispose, this.node, 'click', event => {
            const index = this.indexOf(event);
            if (index >= 0) {
                this.run(this.actions[index].id);
            }
        });
    }

    move(delta: 1 | -1): void {
        const count = this.actions.length;
        this.active = (this.active + delta + count) % count;
        this.highlight();
    }

    runActive(): void {
        const action = this.actions[this.active];
        if (action) {
            this.run(action.id);
        }
    }

    dispose(): void {
        this.toDispose.dispose();
        this.node.remove();
    }

    protected indexOf(event: Event): number {
        const item = event.target instanceof Element ? event.target.closest<HTMLElement>('.forge-branch-action') : null;
        return item ? Number(item.dataset.index) : -1;
    }

    protected highlight(): void {
        for (const item of Array.from(this.node.querySelectorAll<HTMLElement>('.forge-branch-action'))) {
            item.classList.toggle(ITEM_ACTIVE, Number(item.dataset.index) === this.active);
        }
    }

    protected position(anchor: HTMLElement): void {
        const rect = anchor.getBoundingClientRect();
        const popup = anchor.closest('.forge-branches-popup')?.getBoundingClientRect() ?? rect;
        const width = this.node.offsetWidth;
        const height = this.node.offsetHeight;
        let left = popup.right + 2;
        if (left + width > window.innerWidth - GAP_PX * 2) {
            left = Math.max(GAP_PX * 2, popup.left - width - 2);
        }
        const top = Math.max(GAP_PX * 2, Math.min(rect.top - GAP_PX, window.innerHeight - height - GAP_PX * 2));
        this.node.style.left = `${Math.round(left)}px`;
        this.node.style.top = `${Math.round(top)}px`;
    }
}
