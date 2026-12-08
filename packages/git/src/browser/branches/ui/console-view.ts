import { interfaces } from '@theia/core/shared/inversify';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import type { GitToolWindowTabView } from '../branches-api.js';
import { ConsoleModel, ConsoleRow, entryStatusText, formatClock } from '../console-model.js';
import { button, codicon, element, listen, themePx } from './dom.js';
import { BranchesServices } from './services.js';
import { VirtualRows } from './virtual-rows.js';

const SHOW_BACKGROUND_KEY = 'forge.git.console.showBackground';

function readFlag(key: string, fallback: boolean): boolean {
    try {
        const value = window.localStorage.getItem(key);
        return value === null ? fallback : value === 'true';
    } catch {
        return fallback;
    }
}

function writeFlag(key: string, value: boolean): void {
    try {
        window.localStorage.setItem(key, String(value));
    } catch {
        // Storage disabled: the toggle is just not remembered.
    }
}

/**
 * Console tab of the Git tool window: every git command of the project's repositories (history from
 * GitServer.getConsole, then live onConsoleEntry / onConsoleUpdate) as a virtualized list of lines —
 * time, command line (bold), output (stderr of a failed command in the error colour), exit code and
 * duration; background commands (status, auto fetch) dimmed. Follows new output while scrolled to the
 * bottom. Clear empties the view only (the backend keeps its history).
 */
export class ConsoleView implements GitToolWindowTabView {

    readonly node = element('div', 'forge-git-console');
    protected readonly list: VirtualRows;
    protected readonly model = new ConsoleModel();
    protected readonly toDispose = new DisposableCollection();
    protected readonly backgroundToggle = button('forge-git-console-tool forge-git-console-background-toggle', '', 'Show background commands (status, auto fetch)');
    protected rows: readonly ConsoleRow[] = [];
    protected renderedVersion = -1;
    protected frame: number | undefined;
    protected stickToBottom = true;
    protected showBackground = readFlag(SHOW_BACKGROUND_KEY, true);

    constructor(protected readonly services: BranchesServices) {
        this.list = new VirtualRows({
            className: 'forge-git-console-list',
            rowHeight: themePx('--forge-row-height-compact', 20),
            renderRow: index => this.renderRow(index),
            role: 'log',
            ariaLabel: 'Git console',
            overscan: 10
        });
        this.toDispose.push(this.list);
        this.node.tabIndex = -1;

        const toolbar = element('div', 'forge-git-console-toolbar');
        const clear = button('forge-git-console-tool forge-git-console-clear', '', 'Clear the console');
        clear.setAttribute('aria-label', 'Clear the console');
        clear.append(codicon('clear-all'));
        this.backgroundToggle.setAttribute('aria-label', 'Show background commands');
        this.backgroundToggle.append(codicon('eye'));
        this.updateBackgroundToggle();
        toolbar.append(clear, this.backgroundToggle);
        this.node.append(toolbar, this.list.node);

        listen(this.toDispose, clear, 'click', () => this.clear());
        listen(this.toDispose, this.backgroundToggle, 'click', () => {
            this.showBackground = !this.showBackground;
            writeFlag(SHOW_BACKGROUND_KEY, this.showBackground);
            this.updateBackgroundToggle();
            this.renderedVersion = -1;
            this.render();
        });
        listen(this.toDispose, this.list.node, 'scroll', () => {
            this.stickToBottom = this.list.isAtBottom();
        });

        // Subscribe first, then load the history: live entries that arrive meanwhile are merged by id.
        const events = services.events;
        this.toDispose.push(events.onConsoleEntry(entry => {
            this.model.addEntry(entry);
            this.scheduleRender();
        }));
        this.toDispose.push(events.onConsoleUpdate(update => {
            if (this.model.applyUpdate(update)) {
                this.scheduleRender();
            }
        }));
        this.toDispose.push(services.repositories.onDidChangeRepositories(() => {
            this.renderedVersion = -1;
            this.scheduleRender();
        }));
        this.loadHistory().catch(error => console.error('Forge: could not load the git console history', error));
        this.render();
    }

    protected async loadHistory(): Promise<void> {
        await this.services.repositories.ready;
        const root = this.services.projectRoot;
        if (!root) {
            return;
        }
        const snapshot = await this.services.server.getConsole(root);
        this.model.load(snapshot);
        this.stickToBottom = true;
        this.scheduleRender();
    }

    onShow(): void {
        this.renderedVersion = -1;
        this.render();
    }

    onResize(): void {
        this.list.refresh();
        if (this.stickToBottom) {
            this.list.scrollToBottom();
        }
    }

    focus(): void {
        this.list.node.tabIndex = 0;
        this.list.node.focus();
    }

    clear(): void {
        this.model.clear();
        this.stickToBottom = true;
        this.render();
    }

    dispose(): void {
        if (this.frame !== undefined) {
            cancelAnimationFrame(this.frame);
        }
        this.toDispose.dispose();
        this.node.remove();
    }

    protected updateBackgroundToggle(): void {
        this.backgroundToggle.classList.toggle('forge-git-console-tool-on', this.showBackground);
        this.backgroundToggle.setAttribute('aria-pressed', String(this.showBackground));
    }

    protected scheduleRender(): void {
        if (this.frame === undefined) {
            this.frame = requestAnimationFrame(() => {
                this.frame = undefined;
                this.render();
            });
        }
    }

    protected render(): void {
        if (this.renderedVersion === this.model.version) {
            return;
        }
        const stick = this.stickToBottom;
        this.renderedVersion = this.model.version;
        this.rows = this.model.rows(this.showBackground);
        this.list.setCount(this.rows.length);
        this.node.classList.toggle('forge-git-console-empty', this.rows.length === 0);
        if (stick) {
            this.list.scrollToBottom();
            this.stickToBottom = true;
        }
    }

    protected repoName(root: string): string | undefined {
        const repositories = this.services.repositories.repositories;
        return repositories.length > 1 ? repositories.find(repo => repo.root === root)?.name : undefined;
    }

    protected renderRow(index: number): HTMLElement {
        const row = this.rows[index];
        if (!row) {
            return element('div');
        }
        const state = row.state;
        const failed = state.exitCode !== undefined && state.exitCode !== 0;
        if (row.kind === 'header') {
            const node = element('div', 'forge-git-console-entry');
            node.dataset.entryId = String(state.entry.id);
            node.classList.toggle('forge-git-console-background', state.entry.background);
            node.classList.toggle('forge-git-console-failed', failed);
            node.classList.toggle('forge-git-console-running', state.exitCode === undefined);
            node.title = `${state.entry.commandLine}\n${state.entry.repo}`;
            node.append(element('span', 'forge-git-console-time', formatClock(state.entry.startedAt)));
            const repo = this.repoName(state.entry.repo);
            if (repo) {
                node.append(element('span', 'forge-git-console-repo', repo));
            }
            node.append(
                element('span', 'forge-git-console-command', state.entry.commandLine),
                element('span', 'forge-git-console-status', entryStatusText(state))
            );
            return node;
        }
        if (row.kind === 'more') {
            return element('div', 'forge-git-console-line forge-git-console-more', `… ${row.count} more lines`);
        }
        const node = element('div', `forge-git-console-line forge-git-console-${row.stream}`, row.text || ' ');
        node.classList.toggle('forge-git-console-failed', failed);
        return node;
    }
}

export function createConsoleView(container: interfaces.Container): GitToolWindowTabView {
    return new ConsoleView(new BranchesServices(container));
}
