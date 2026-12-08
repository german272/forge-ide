import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { ForgeGitCommands } from '@forge/core';
import type { GitCommitDetails, GitContainingRefs, GitLogCommit } from '../../../common/git-advanced-protocol.js';
import type { GitChange } from '../../../common/git-protocol.js';
import { EMPTY_TREE_OID } from '../../../common/log/log-parser.js';
import type { GitOpenDiffArgs } from '../../git-frontend-api.js';
import { element, listen } from '../../branches/ui/dom.js';
import { VirtualRows } from '../../branches/ui/virtual-rows.js';
import { formatFullDate } from '../log-model.js';
import type { LogServices } from './log-services.js';

const KIND_LETTERS: Readonly<Record<GitChange['kind'], string>> = {
    modified: 'M', added: 'A', deleted: 'D', renamed: 'R', copied: 'C', typechange: 'T', untracked: 'U', conflict: '!'
};

/** Details are fetched a moment after the selection settles (arrow keys held down). */
const DETAILS_DELAY_MS = 60;
const CACHE_SIZE = 64;

class Lru<V> {
    protected readonly map = new Map<string, V>();
    constructor(protected readonly size: number) { }
    get(key: string): V | undefined {
        const value = this.map.get(key);
        if (value !== undefined) {
            this.map.delete(key);
            this.map.set(key, value);
        }
        return value;
    }
    set(key: string, value: V): void {
        this.map.delete(key);
        this.map.set(key, value);
        if (this.map.size > this.size) {
            const oldest = this.map.keys().next().value;
            if (oldest !== undefined) {
                this.map.delete(oldest);
            }
        }
    }
    clear(): void {
        this.map.clear();
    }
}

/**
 * The details panel on the right of the Log: changed files of the selected commit (double click / Enter →
 * diff first parent ↔ commit), full message, author / committer, and the branches and tags containing it
 * (a slower call, shown when it arrives).
 */
export class LogDetails implements Disposable {

    readonly node = element('div', 'forge-git-log-details');
    protected readonly header = element('div', 'forge-git-log-details-header');
    protected readonly files: VirtualRows;
    protected readonly info = element('div', 'forge-git-log-details-info');
    protected readonly toDispose = new DisposableCollection();
    protected readonly detailsCache = new Lru<GitCommitDetails>(CACHE_SIZE);
    protected readonly refsCache = new Lru<GitContainingRefs>(CACHE_SIZE);
    protected repo: string | undefined;
    protected details: GitCommitDetails | undefined;
    protected changes: readonly GitChange[] = [];
    protected selectedFile = -1;
    protected generation = 0;
    protected timer: ReturnType<typeof setTimeout> | undefined;

    constructor(protected readonly services: LogServices, rowHeight: number) {
        this.files = new VirtualRows({
            className: 'forge-git-log-files',
            rowHeight,
            renderRow: index => this.renderFile(index),
            role: 'listbox',
            ariaLabel: 'Changed files'
        });
        this.files.node.tabIndex = 0;
        this.toDispose.push(this.files);
        this.node.append(this.header, this.files.node, this.info);
        this.showEmpty('Select a commit to see its details');

        listen(this.toDispose, this.files.node, 'mousedown', event => {
            const index = this.fileIndexOf(event.target);
            if (index >= 0) {
                this.selectFile(index);
            }
        });
        listen(this.toDispose, this.files.node, 'dblclick', event => {
            const index = this.fileIndexOf(event.target);
            if (index >= 0) {
                this.openDiff(index);
            }
        });
        listen(this.toDispose, this.files.node, 'keydown', event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const next = Math.max(0, Math.min(this.changes.length - 1, this.selectedFile + (event.key === 'ArrowDown' ? 1 : -1)));
                this.selectFile(next);
                this.files.scrollToIndex(next);
            } else if (event.key === 'Enter' && this.selectedFile >= 0) {
                event.preventDefault();
                this.openDiff(this.selectedFile);
            }
        });
    }

    /** Clears the caches (refs changed: containing branches may differ). */
    invalidate(): void {
        this.refsCache.clear();
    }

    /** Shows the commit (or a hint for none / several selected commits). */
    show(repo: string, commit: GitLogCommit | undefined, selectedCount: number): void {
        clearTimeout(this.timer);
        const generation = ++this.generation;
        this.repo = repo;
        if (!commit) {
            this.showEmpty(selectedCount > 1 ? `${selectedCount} commits selected` : 'Select a commit to see its details');
            return;
        }
        if (this.details?.oid === commit.oid) {
            if (this.node.classList.contains('forge-git-log-details-loading')) {
                // Back to the commit on screen before another one finished loading.
                this.render(this.details);
            }
            this.loadRefs(repo, commit.oid, generation);
            return;
        }
        const cached = this.detailsCache.get(`${repo}\0${commit.oid}`);
        if (cached) {
            this.render(cached);
            this.loadRefs(repo, commit.oid, generation);
            return;
        }
        this.header.textContent = commit.subject;
        this.node.classList.add('forge-git-log-details-loading');
        this.timer = setTimeout(() => {
            this.load(repo, commit.oid, generation).catch(error => {
                if (generation === this.generation) {
                    this.showEmpty(`Cannot read the commit: ${error instanceof Error ? error.message : String(error)}`);
                }
            });
        }, DETAILS_DELAY_MS);
    }

    protected async load(repo: string, oid: string, generation: number): Promise<void> {
        const details = await this.services.server.getCommitDetails(repo, oid);
        this.detailsCache.set(`${repo}\0${oid}`, details);
        if (generation !== this.generation) {
            return;
        }
        this.render(details);
        this.loadRefs(repo, oid, generation);
    }

    protected loadRefs(repo: string, oid: string, generation: number): void {
        const key = `${repo}\0${oid}`;
        const cached = this.refsCache.get(key);
        if (cached) {
            this.renderRefs(cached);
            return;
        }
        this.renderRefs(undefined);
        this.services.server.getContainingRefs(repo, oid).then(refs => {
            this.refsCache.set(key, refs);
            if (generation === this.generation) {
                this.renderRefs(refs);
            }
        }, error => console.warn('Forge git: containing refs', error));
    }

    protected showEmpty(text: string): void {
        this.details = undefined;
        this.changes = [];
        this.selectedFile = -1;
        this.node.classList.remove('forge-git-log-details-loading');
        this.node.classList.add('forge-git-log-details-empty');
        delete this.node.dataset.oid;
        this.header.textContent = text;
        this.files.setCount(0);
        this.info.replaceChildren();
    }

    protected render(details: GitCommitDetails): void {
        this.details = details;
        this.changes = details.changes;
        this.selectedFile = -1;
        this.node.classList.remove('forge-git-log-details-loading', 'forge-git-log-details-empty');
        this.node.dataset.oid = details.oid;
        this.header.textContent = `${details.changes.length} file${details.changes.length === 1 ? '' : 's'} changed`;
        this.files.setCount(details.changes.length);
        this.files.node.scrollTop = 0;

        const message = element('div', 'forge-git-log-details-message', details.message);
        const meta = element('div', 'forge-git-log-details-meta');
        const hash = element('span', 'forge-git-log-details-hash', details.oid);
        hash.title = 'Commit hash';
        meta.append(hash);
        meta.append(element('div', 'forge-git-log-details-author',
            `${details.author} <${details.authorEmail}> on ${formatFullDate(details.date)}`));
        if (details.committer !== details.author || details.committerEmail !== details.authorEmail || details.commitDate !== details.date) {
            meta.append(element('div', 'forge-git-log-details-committer',
                `committed by ${details.committer} <${details.committerEmail}> on ${formatFullDate(details.commitDate)}`));
        }
        if (details.parents.length > 1) {
            meta.append(element('div', 'forge-git-log-details-parents', `Merge of ${details.parents.map(p => p.substring(0, 8)).join(', ')}`));
        }
        const refs = element('div', 'forge-git-log-details-refs');
        this.info.replaceChildren(message, meta, refs);
    }

    protected renderRefs(refs: GitContainingRefs | undefined): void {
        const node = this.info.querySelector<HTMLElement>('.forge-git-log-details-refs');
        if (!node) {
            return;
        }
        if (!refs) {
            node.textContent = 'Looking for branches…';
            node.classList.add('forge-git-log-details-refs-loading');
            return;
        }
        node.classList.remove('forge-git-log-details-refs-loading');
        const more = refs.truncated ? ' …' : '';
        const lines: string[] = [];
        lines.push(refs.branches.length > 0
            ? `In ${refs.branches.length}${refs.truncated ? '+' : ''} branch${refs.branches.length === 1 ? '' : 'es'}: ${refs.branches.join(', ')}${more}`
            : 'Not in any branch');
        if (refs.tags.length > 0) {
            lines.push(`Tags: ${refs.tags.join(', ')}${more}`);
        }
        node.replaceChildren(...lines.map(line => element('div', undefined, line)));
    }

    protected renderFile(index: number): HTMLElement {
        const change = this.changes[index];
        if (!change) {
            return element('div');
        }
        const row = element('div', `forge-git-log-file forge-git-log-file-${change.kind}`);
        row.setAttribute('role', 'option');
        row.dataset.path = change.path;
        row.setAttribute('aria-selected', String(index === this.selectedFile));
        row.classList.toggle('forge-git-log-file-selected', index === this.selectedFile);
        const slash = change.path.lastIndexOf('/');
        row.append(
            element('span', 'forge-git-log-file-kind', KIND_LETTERS[change.kind]),
            element('span', 'forge-git-log-file-name', change.path.substring(slash + 1)),
            element('span', 'forge-git-log-file-dir', slash > 0 ? change.path.substring(0, slash) : '')
        );
        row.title = change.origPath ? `${change.origPath} → ${change.path}` : change.path;
        return row;
    }

    protected fileIndexOf(target: EventTarget | null): number {
        const row = target instanceof Element ? target.closest<HTMLElement>('.forge-git-log-file') : null;
        return row?.dataset.index !== undefined ? Number(row.dataset.index) : -1;
    }

    protected selectFile(index: number): void {
        this.selectedFile = index;
        this.files.refresh();
    }

    protected openDiff(index: number): void {
        const change = this.changes[index];
        const details = this.details;
        if (!change || !details || !this.repo) {
            return;
        }
        const args: GitOpenDiffArgs = {
            repo: this.repo,
            path: change.path,
            origPath: change.origPath,
            // Root commits: the empty tree (a missing file in a revision reads as empty).
            left: details.parents[0] ?? EMPTY_TREE_OID,
            right: details.oid,
            selectHunks: false
        };
        this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, args)
            .catch(error => this.services.messages.error(`Cannot open the diff: ${error instanceof Error ? error.message : String(error)}`));
    }

    dispose(): void {
        clearTimeout(this.timer);
        this.toDispose.dispose();
    }
}
