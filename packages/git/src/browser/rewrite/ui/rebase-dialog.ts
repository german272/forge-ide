import { AbstractDialog, DialogError, DialogMode } from '@theia/core/lib/browser/dialogs';
import { Message } from '@theia/core/lib/browser/widgets/widget';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitRebaseAction, GitRebaseEntry, GitRebasePlan } from '../../../common/git-advanced-protocol.js';
import { RebaseEditorModel } from '../../../common/rewrite/rebase-editor.js';
import { REBASE_ACTIONS, isMeldAction } from '../../../common/rewrite/rebase-todo.js';
import { button, codicon, element, listen, themePx } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';

const ACTION_LABELS: Readonly<Record<GitRebaseAction, string>> = {
    pick: 'Pick', reword: 'Reword', edit: 'Edit', squash: 'Squash', fixup: 'Fixup', drop: 'Drop'
};

/** Single-key shortcuts of the commit list (as WebStorm's toolbar mnemonics). */
const ACTION_KEYS: Readonly<Record<string, GitRebaseAction>> = {
    p: 'pick', r: 'reword', e: 'edit', s: 'squash', f: 'fixup', d: 'drop', Delete: 'drop', Backspace: 'drop'
};

const ACTION_TOOLTIPS: Readonly<Record<GitRebaseAction, string>> = {
    pick: 'Pick: keep the commit (P)',
    reword: 'Reword: change the commit message (R)',
    edit: 'Edit: stop after this commit to amend it (E)',
    squash: 'Squash: meld into the previous commit, combining messages (S)',
    fixup: 'Fixup: meld into the previous commit, discarding this message (F)',
    drop: 'Drop: remove the commit (D)'
};

const ROW_MIME = 'application/x-forge-rebase-row';

function formatDate(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}

/**
 * Interactive rebase dialog: the commits of the plan oldest first (applied top to bottom, like git's todo),
 * an action per row (dropdown, toolbar, P/R/E/S/F/D keys), reordering by drag and drop or Alt+↑/↓, and a
 * message editor for reword rows and squash groups. The list is virtualized (fixed row height).
 */
export class RebaseDialog extends AbstractDialog<GitRebaseEntry[]> {

    protected readonly model: RebaseEditorModel;
    protected readonly list: VirtualRows;
    protected readonly rowHeight = themePx('--forge-row-height', 24);
    protected readonly toolbarButtons = new Map<GitRebaseAction, HTMLButtonElement>();
    protected readonly moveUp = button('forge-rebase-tool forge-rebase-move-up', '', 'Move Up (Alt+↑)');
    protected readonly moveDown = button('forge-rebase-tool forge-rebase-move-down', '', 'Move Down (Alt+↓)');
    protected readonly messageLabel = element('div', 'forge-rebase-message-label');
    protected readonly message = element('textarea', 'theia-input forge-rebase-message');
    protected readonly dropIndicator = element('div', 'forge-rebase-drop-indicator');
    protected readonly listeners = new DisposableCollection();
    protected selected = 0;
    protected dragFrom: number | undefined;
    protected dropAt: number | undefined;

    constructor(protected readonly plan: GitRebasePlan, branch: string | undefined) {
        super({ title: 'Interactive Rebase', maxWidth: 960 });
        this.addClass('forge-rebase-dialog');
        this.model = new RebaseEditorModel(plan.commits);
        const count = plan.commits.length;
        const onto = plan.upstream ? plan.upstream.substring(0, 8) : 'the root';
        this.contentNode.append(element('div', 'forge-git-dialog-text forge-rebase-summary',
            `Rebasing ${count} commit${count === 1 ? '' : 's'}${branch ? ` of '${branch}'` : ''} onto ${onto}. Commits are applied from top to bottom.`));
        if (plan.blocked) {
            this.contentNode.append(element('div', 'forge-rebase-blocked', plan.blocked));
        }

        const toolbar = element('div', 'forge-rebase-toolbar');
        toolbar.setAttribute('role', 'toolbar');
        for (const action of REBASE_ACTIONS) {
            const tool = button('forge-rebase-tool forge-rebase-action', ACTION_LABELS[action], ACTION_TOOLTIPS[action]);
            tool.dataset.action = action;
            listen(this.listeners, tool, 'click', () => this.setAction(this.selected, action));
            this.toolbarButtons.set(action, tool);
            toolbar.append(tool);
        }
        this.moveUp.append(codicon('arrow-up'));
        this.moveDown.append(codicon('arrow-down'));
        listen(this.listeners, this.moveUp, 'click', () => this.moveSelected(-1));
        listen(this.listeners, this.moveDown, 'click', () => this.moveSelected(1));
        toolbar.append(element('span', 'forge-rebase-tool-separator'), this.moveUp, this.moveDown);

        const header = element('div', 'forge-rebase-columns');
        for (const [className, text] of [['grip', ''], ['action', 'Action'], ['hash', 'Hash'], ['subject', 'Subject'], ['author', 'Author'], ['date', 'Date']]) {
            header.append(element('span', `forge-rebase-cell forge-rebase-${className}`, text));
        }
        this.list = new VirtualRows({
            className: 'forge-rebase-list',
            rowHeight: this.rowHeight,
            role: 'listbox',
            ariaLabel: 'Commits to rebase, oldest first',
            renderRow: index => this.renderRow(index)
        });
        this.list.node.tabIndex = 0;
        this.list.node.style.height = `${Math.min(Math.max(count, 4), 14) * this.rowHeight}px`;
        this.list.node.append(this.dropIndicator);
        this.listenList();

        const table = element('div', 'forge-rebase-table');
        table.append(header, this.list.node);

        this.message.rows = 5;
        this.message.spellcheck = false;
        this.message.setAttribute('aria-label', 'Commit message');
        listen(this.listeners, this.message, 'input', () => {
            this.model.setMessage(this.selected, this.message.value);
            this.list.refresh();
            this.update();
        });

        this.contentNode.append(toolbar, table,
            element('div', 'forge-rebase-hint', 'P, R, E, S, F, D change the action of the selected commit; Alt+↑ / Alt+↓ or drag and drop reorder.'),
            this.messageLabel, this.message);
        this.appendCloseButton('Cancel');
        this.appendAcceptButton('Start Rebasing').classList.add('forge-rebase-start');
        this.list.setCount(count);
        this.updateSelection();
    }

    get value(): GitRebaseEntry[] {
        return this.model.entries();
    }

    protected override isValid(_value: GitRebaseEntry[], _mode: DialogMode): DialogError {
        return this.plan.blocked ?? this.model.validate() ?? '';
    }

    protected override handleEnter(event: KeyboardEvent): boolean | void {
        if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) {
            return false;
        }
        return super.handleEnter(event);
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.list.node.focus();
    }

    override dispose(): void {
        this.listeners.dispose();
        this.list.dispose();
        super.dispose();
    }

    // -----------------------------------------------------------------------------------------------------
    // Rows

    protected renderRow(index: number): HTMLElement {
        const row = this.model.rows[index];
        const node = element('div', 'forge-rebase-row');
        node.setAttribute('role', 'option');
        node.setAttribute('aria-selected', String(index === this.selected));
        node.dataset.oid = row.commit.oid;
        node.dataset.action = row.action;
        node.classList.toggle('selected', index === this.selected);
        node.classList.toggle('meld', isMeldAction(row.action));
        node.draggable = true;

        const grip = element('span', 'forge-rebase-cell forge-rebase-grip');
        grip.append(codicon('gripper'));
        const select = element('select', 'forge-rebase-cell forge-rebase-action forge-rebase-row-action');
        select.setAttribute('aria-label', `Action for ${row.commit.shortOid}`);
        for (const action of REBASE_ACTIONS) {
            const option = element('option', undefined, ACTION_LABELS[action]);
            option.value = action;
            option.selected = action === row.action;
            select.append(option);
        }
        select.addEventListener('change', () => this.setAction(index, select.value as GitRebaseAction));
        select.addEventListener('mousedown', () => this.select(index, false));
        const subjectText = row.action === 'reword' && row.message !== undefined ? row.message.split('\n', 1)[0] : row.commit.subject;
        const subject = element('span', 'forge-rebase-cell forge-rebase-subject', subjectText);
        subject.title = row.commit.message;
        node.append(
            grip,
            select,
            element('span', 'forge-rebase-cell forge-rebase-hash', row.commit.shortOid),
            subject,
            element('span', 'forge-rebase-cell forge-rebase-author', row.commit.author),
            element('span', 'forge-rebase-cell forge-rebase-date', formatDate(row.commit.date))
        );
        node.addEventListener('mousedown', event => {
            if (!(event.target instanceof HTMLSelectElement)) {
                this.select(index, true);
            }
        });
        node.addEventListener('dragstart', event => {
            this.dragFrom = index;
            event.dataTransfer?.setData(ROW_MIME, String(index));
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = 'move';
            }
        });
        node.addEventListener('dragend', () => this.endDrag());
        return node;
    }

    protected listenList(): void {
        const node = this.list.node;
        listen(this.listeners, node, 'keydown', event => this.onListKey(event));
        listen(this.listeners, node, 'dragover', event => {
            if (this.dragFrom === undefined) {
                return;
            }
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'move';
            }
            const top = node.getBoundingClientRect().top - node.scrollTop;
            const at = Math.max(0, Math.min(this.model.length, Math.round((event.clientY - top) / this.rowHeight)));
            this.dropAt = at;
            this.dropIndicator.style.top = `${at * this.rowHeight}px`;
            this.dropIndicator.classList.add('visible');
        });
        listen(this.listeners, node, 'dragleave', event => {
            if (!(event.relatedTarget instanceof Node) || !node.contains(event.relatedTarget)) {
                this.dropIndicator.classList.remove('visible');
            }
        });
        listen(this.listeners, node, 'drop', event => {
            const from = this.dragFrom;
            const at = this.dropAt;
            if (from === undefined || at === undefined) {
                return;
            }
            event.preventDefault();
            this.endDrag();
            this.moveRow(from, at > from ? at - 1 : at);
        });
    }

    protected endDrag(): void {
        this.dragFrom = undefined;
        this.dropAt = undefined;
        this.dropIndicator.classList.remove('visible');
    }

    protected onListKey(event: KeyboardEvent): void {
        if (event.target !== this.list.node || event.metaKey || event.ctrlKey) {
            return;
        }
        const last = this.model.length - 1;
        let handled = true;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            const delta = event.key === 'ArrowUp' ? -1 : 1;
            if (event.altKey) {
                this.moveSelected(delta);
            } else {
                this.select(Math.max(0, Math.min(last, this.selected + delta)), true);
            }
        } else if (event.key === 'Home' || event.key === 'End') {
            this.select(event.key === 'Home' ? 0 : last, true);
        } else if (!event.altKey && !event.shiftKey && ACTION_KEYS[event.key] !== undefined) {
            this.setAction(this.selected, ACTION_KEYS[event.key]);
        } else {
            handled = false;
        }
        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
    }

    // -----------------------------------------------------------------------------------------------------
    // Changes

    protected select(index: number, focusList: boolean): void {
        if (index < 0 || index >= this.model.length) {
            return;
        }
        // No re-render: the row under the mouse must stay the same element so that dragging can start.
        const previous = this.selected;
        this.selected = index;
        for (const i of [previous, index]) {
            const node = this.list.rowElement(i);
            node?.classList.toggle('selected', i === index);
            node?.setAttribute('aria-selected', String(i === index));
        }
        this.list.scrollToIndex(index);
        this.updateSelection();
        if (focusList) {
            this.list.node.focus();
        }
    }

    protected setAction(index: number, action: GitRebaseAction): void {
        if (index < 0 || index >= this.model.length) {
            return;
        }
        this.model.setAction(index, action);
        this.selected = index;
        this.list.refresh();
        this.updateSelection();
        this.update();
        if (action === 'reword' || (action === 'squash' && this.model.messageTarget(index).kind === 'squash')) {
            this.message.focus();
        } else {
            this.list.node.focus();
        }
    }

    protected moveSelected(delta: number): void {
        this.moveRow(this.selected, this.selected + delta);
    }

    protected moveRow(from: number, to: number): void {
        const index = this.model.move(from, to);
        this.selected = index;
        this.list.refresh();
        this.list.scrollToIndex(index);
        this.updateSelection();
        this.update();
        this.list.node.focus();
    }

    /** Toolbar state and the message editor of the selected row. */
    protected updateSelection(): void {
        const row = this.model.rows[this.selected];
        for (const [action, tool] of this.toolbarButtons) {
            tool.classList.toggle('active', row?.action === action);
            tool.disabled = row === undefined;
        }
        this.moveUp.disabled = this.selected <= 0;
        this.moveDown.disabled = this.selected >= this.model.length - 1;
        const target = this.model.messageTarget(this.selected);
        this.messageLabel.textContent = target.kind === 'reword' ? `New message for ${row?.commit.shortOid ?? ''}:`
            : target.kind === 'squash' ? `Message of the squashed commit (${target.rows.length} commits):`
                : 'Message (choose Reword or Squash to edit):';
        this.message.readOnly = target.kind === 'none';
        this.message.dataset.target = target.kind;
        if (this.message.value !== target.text) {
            this.message.value = target.text;
        }
    }
}

/** Shows the dialog; the entries to rebase, or undefined when cancelled. */
export function showRebaseDialog(plan: GitRebasePlan, branch: string | undefined): Promise<GitRebaseEntry[] | undefined> {
    return new RebaseDialog(plan, branch).open();
}
