import '../../../../src/browser/stash/style/stash.css';
import { interfaces } from '@theia/core/shared/inversify';
import { DiffUris } from '@theia/core/lib/browser/diff-uris';
import { open } from '@theia/core/lib/browser/opener-service';
import type { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import URI from '@theia/core/lib/common/uri';
import type { GitShelf, GitStoppedResult } from '../../../common/git-advanced-protocol.js';
import type { GitOperationResult } from '../../../common/git-protocol.js';
import type { GitToolWindowTabView } from '../../branches/branches-api.js';
import { confirm, promptText } from '../../branches/ui/dialogs.js';
import { joinRepoPath } from '../../diff/logic/revision-query.js';
import { UNVERSIONED_LIST_ID } from '../../commit/commit-tree.js';
import { defaultShelfName, encodeShelfQuery, formatEntryDate, ShelfSide } from '../shelf-query.js';
import { SelectedShelf, SelectedStash, SHELF_SCHEME, StashUi } from '../stash-api.js';
import { ShelfResourceResolver } from '../stash-contribution.js';
import { RepoChoice, ShelveDialog, ShelveFile, StashDialog, UnshelveDialog, UnstashDialog } from './dialogs.js';
import { StashServices } from './services.js';
import { ShelfView, StashView } from './stash-views.js';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function firstLine(text: string | undefined): string {
    return (text ?? '').split('\n').map(line => line.trim()).find(Boolean) ?? '';
}

/** The lazily loaded part of the stash module: tab views, dialogs and the actions behind the commands. */
export class StashUiImpl implements StashUi {

    constructor(protected readonly services: StashServices, protected readonly shelfContent: ShelfResourceResolver) { }

    createStashView(): GitToolWindowTabView {
        return new StashView(this.services);
    }

    createShelfView(): GitToolWindowTabView {
        return new ShelfView(this.services, (shelf, path) => {
            this.openShelvedDiff(shelf, path).catch(error => this.services.messages.error(`Could not open the diff: ${errorMessage(error)}`));
        });
    }

    protected get repoChoices(): RepoChoice[] {
        return this.services.repositories.repositories.map(repo => ({ root: repo.root, name: repo.name }));
    }

    protected get defaultRepo(): string | undefined {
        return this.services.state.stash?.repo ?? this.services.repositories.primary?.root;
    }

    // ------------------------------------------------------------------------------------------- stash

    async stashChanges(): Promise<void> {
        const repo = this.defaultRepo;
        if (!repo) {
            this.services.messages.info('The project is not under Git');
            return;
        }
        const value = await new StashDialog(this.repoChoices, repo).open();
        if (!value) {
            return;
        }
        const result = await this.services.server.stash({
            repo: value.repo, message: value.message || undefined, includeUntracked: value.includeUntracked, keepIndex: value.keepIndex
        });
        this.report(result, 'Changes stashed', 'Stash failed');
    }

    async unstashChanges(): Promise<void> {
        const repo = this.defaultRepo;
        if (!repo) {
            this.services.messages.info('The project is not under Git');
            return;
        }
        const dialog = new UnstashDialog(this.repoChoices, repo, root => this.services.server.getStashes(root), this.services.state.stash?.entry.oid);
        const value = await dialog.open();
        if (!value) {
            return;
        }
        await this.runUnstash({ repo: value.repo, entry: value.entry }, value.pop, value.reinstateIndex, value.branch);
    }

    async applyStash(pop: boolean): Promise<void> {
        const target = await this.targetStash(pop ? 'Pop Stash' : 'Apply Stash');
        if (target) {
            await this.runUnstash(target, pop, false);
        }
    }

    async dropStash(): Promise<void> {
        const target = await this.targetStash('Drop Stash');
        if (!target) {
            return;
        }
        const ok = await confirm('Drop Stash', `Drop ${target.entry.ref} «${target.entry.message}»? This cannot be undone.`, 'Drop');
        if (ok) {
            this.report(await this.services.server.dropStash(target.repo, target.entry.ref), `Dropped ${target.entry.ref}`, 'Drop stash failed');
        }
    }

    async clearStashes(): Promise<void> {
        const repo = this.defaultRepo;
        if (!repo) {
            return;
        }
        const stashes = await this.services.server.getStashes(repo);
        if (stashes.length === 0) {
            this.services.messages.info('No stashes');
            return;
        }
        const name = this.services.repoLabel(repo);
        const ok = await confirm('Clear Stashes', `Remove all ${stashes.length} stash(es)${name ? ` of ${name}` : ''}? This cannot be undone.`, 'Clear');
        if (ok) {
            this.report(await this.services.server.clearStashes(repo), 'Stashes cleared', 'Clear stashes failed');
        }
    }

    async unstashAsBranch(): Promise<void> {
        const target = await this.targetStash('Unstash as Branch');
        if (!target) {
            return;
        }
        const branch = await promptText({
            title: 'Unstash as Branch',
            label: 'New branch name',
            ok: 'Create Branch',
            validate: value => !value.trim() ? 'Enter a branch name'
                : /[\s~^:?*[\\]/.test(value.trim()) || value.trim().startsWith('-') ? 'Invalid branch name' : ''
        });
        if (branch) {
            await this.runUnstash(target, true, false, branch);
        }
    }

    protected async runUnstash(target: SelectedStash, pop: boolean, reinstateIndex: boolean, branch?: string): Promise<void> {
        const result = await this.services.server.unstash({ repo: target.repo, ref: target.entry.ref, pop, reinstateIndex, branch });
        const done = branch ? `Unstashed ${target.entry.ref} to the new branch ${branch}` : pop ? `Popped ${target.entry.ref}` : `Applied ${target.entry.ref}`;
        this.reportStopped(result, done, 'Unstash failed');
    }

    /** The stash selected in the Stash tab, else a quick pick over the stashes of the project's repositories. */
    protected async targetStash(title: string): Promise<SelectedStash | undefined> {
        const selected = this.services.state.stash;
        if (selected) {
            // The selection may be stale (the tab reloads only while visible): look the stash up by commit id.
            const entry = (await this.services.server.getStashes(selected.repo)).find(candidate => candidate.oid === selected.entry.oid);
            if (entry) {
                return { repo: selected.repo, entry };
            }
            this.services.state.stash = undefined;
        }
        const items: (QuickPickItem & { readonly target: SelectedStash })[] = [];
        for (const repo of this.services.repositories.repositories) {
            const name = this.services.repoLabel(repo.root);
            for (const entry of await this.services.server.getStashes(repo.root)) {
                items.push({
                    label: entry.message,
                    description: [entry.ref, name, entry.branch].filter(Boolean).join(' · '),
                    detail: formatEntryDate(entry.date),
                    target: { repo: repo.root, entry }
                });
            }
        }
        if (items.length === 0) {
            this.services.messages.info('No stashes');
            return undefined;
        }
        const picked = await this.services.quickInput.showQuickPick(items, { title, placeholder: 'Select a stash' });
        return picked?.target;
    }

    // ------------------------------------------------------------------------------------------- shelf

    async shelveChanges(): Promise<void> {
        const projectId = this.services.projectId;
        if (!projectId || this.services.repositories.repositories.length === 0) {
            this.services.messages.info('The project is not under Git');
            return;
        }
        await this.services.changelists.load();
        const changelists = this.services.changelists;
        const all = changelists.files.filter(file => file.kind !== 'conflict');
        if (all.length === 0) {
            this.services.messages.info('No changes to shelve');
            return;
        }
        const activeId = changelists.data.activeId;
        const inActive = all.filter(file => file.listId === activeId);
        const checked = new Set((inActive.length > 0 ? inActive : all).map(file => file.path));
        const files: ShelveFile[] = [...all]
            .sort((a, b) => Number(a.listId === UNVERSIONED_LIST_ID) - Number(b.listId === UNVERSIONED_LIST_ID) || a.relPath.localeCompare(b.relPath))
            .map(file => ({ repo: file.repo, repoName: file.repoName, path: file.relPath, kind: file.kind, checked: checked.has(file.path) }));
        const activeName = changelists.data.lists.find(list => list.id === activeId)?.name;
        const multiRepo = new Set(all.map(file => file.repo)).size > 1;
        const value = await new ShelveDialog(files, defaultShelfName(activeName), multiRepo).open();
        if (!value) {
            return;
        }
        const byRepo = new Map<string, string[]>();
        for (const file of value.files) {
            byRepo.set(file.repo, [...byRepo.get(file.repo) ?? [], file.path]);
        }
        const errors: string[] = [];
        let shelved = 0;
        for (const [repo, paths] of byRepo) {
            try {
                const result = await this.services.server.shelve({ projectId, repo, name: value.name, paths, rollback: value.rollback });
                if (result.shelf) {
                    shelved += result.shelf.files.length;
                }
                if (!result.ok) {
                    errors.push(firstLine(result.error) || 'Shelve failed');
                }
            } catch (error) {
                errors.push(errorMessage(error));
            }
        }
        this.services.state.shelvesChanged();
        if (errors.length > 0) {
            this.services.messages.error(`Shelve: ${errors.join('; ')}`);
        } else {
            this.services.messages.info(`Shelved ${shelved} ${shelved === 1 ? 'file' : 'files'} to «${value.name}»`);
        }
    }

    async unshelve(): Promise<void> {
        const target = await this.targetShelf('Unshelve');
        if (!target) {
            return;
        }
        const value = await new UnshelveDialog(target.shelf, target.paths).open();
        if (!value) {
            return;
        }
        try {
            const result = await this.services.server.unshelve({
                projectId: target.shelf.projectId,
                shelfId: target.shelf.id,
                paths: value.all ? undefined : value.paths,
                removeApplied: value.removeApplied
            });
            this.reportStopped(result, `Unshelved «${target.shelf.name}»`, 'Unshelve failed');
        } finally {
            this.services.state.shelvesChanged();
        }
    }

    async deleteShelf(): Promise<void> {
        const target = await this.targetShelf('Delete Shelved Changes');
        if (!target) {
            return;
        }
        const ok = await confirm('Delete Shelved Changes', `Delete «${target.shelf.name}» (${target.shelf.files.length} files)? This cannot be undone.`, 'Delete');
        if (!ok) {
            return;
        }
        try {
            await this.services.server.deleteShelf(target.shelf.projectId, target.shelf.id);
            this.services.state.shelf = undefined;
        } catch (error) {
            this.services.messages.error(`Delete failed: ${errorMessage(error)}`);
        }
        this.services.state.shelvesChanged();
    }

    async renameShelf(): Promise<void> {
        const target = await this.targetShelf('Rename Shelved Changes');
        if (!target) {
            return;
        }
        const name = await promptText({
            title: 'Rename Shelved Changes',
            label: 'Name',
            initialValue: target.shelf.name,
            ok: 'Rename',
            validate: value => value.trim() ? '' : 'Enter a name'
        });
        if (!name || name === target.shelf.name) {
            return;
        }
        try {
            await this.services.server.renameShelf(target.shelf.projectId, target.shelf.id, name);
        } catch (error) {
            this.services.messages.error(`Rename failed: ${errorMessage(error)}`);
        }
        this.services.state.shelvesChanged();
    }

    /** The shelf selected in the Shelf tab, else a quick pick over the project's shelves. */
    protected async targetShelf(title: string): Promise<SelectedShelf | undefined> {
        const projectId = this.services.projectId;
        const shelves = projectId ? await this.services.server.getShelves(projectId) : [];
        const selected = this.services.state.shelf;
        if (selected) {
            // The selection may be stale (the tab reloads only while visible).
            const shelf = shelves.find(candidate => candidate.id === selected.shelf.id);
            if (shelf) {
                const paths = selected.paths.filter(p => shelf.files.some(file => file.path === p));
                return { shelf, paths };
            }
            this.services.state.shelf = undefined;
        }
        if (shelves.length === 0) {
            this.services.messages.info('No shelved changes');
            return undefined;
        }
        const items = shelves.map(shelf => ({
            label: shelf.name,
            description: `${shelf.files.length} ${shelf.files.length === 1 ? 'file' : 'files'}`,
            detail: formatEntryDate(shelf.date),
            shelf
        }));
        const picked = await this.services.quickInput.showQuickPick(items, { title, placeholder: 'Select shelved changes' });
        return picked ? { shelf: picked.shelf, paths: [] } : undefined;
    }

    /** Read-only diff of a shelved file: `forge-shelf:` before ↔ after. */
    protected async openShelvedDiff(shelf: GitShelf, path: string): Promise<void> {
        const content = await this.shelfContent.load(shelf.projectId, shelf.id, path);
        if (content.binary) {
            this.services.messages.info(`${path} is a binary file: no diff to show`);
            return;
        }
        const side = (which: ShelfSide) => URI.fromFilePath(joinRepoPath(shelf.repo, path)).withScheme(SHELF_SCHEME)
            .withQuery(encodeShelfQuery({ projectId: shelf.projectId, shelfId: shelf.id, path, side: which }));
        const name = path.substring(path.lastIndexOf('/') + 1);
        await open(this.services.opener, DiffUris.encode(side('before'), side('after'), `${name} (Shelf: ${shelf.name})`));
    }

    // ------------------------------------------------------------------------------------------ report

    protected report(result: GitOperationResult, done: string, failed: string): void {
        if (result.ok) {
            this.services.messages.info(done);
        } else if (result.error === 'No local changes to save') {
            this.services.messages.info(result.error);
        } else if (!result.cancelled) {
            this.services.messages.error(`${failed}: ${firstLine(result.error) || firstLine(result.output)}`);
        }
    }

    /** Conflicts only notify: the merge module opens the conflicts dialog when the status shows them. */
    protected reportStopped(result: GitStoppedResult, done: string, failed: string): void {
        if (result.stopped === 'conflicts' || (result.conflicts && result.conflicts.length > 0)) {
            const count = result.conflicts?.length ?? 0;
            this.services.messages.warn(`${firstLine(result.error) || `Conflicts in ${count} file(s)`}. Resolve them to finish.`);
            return;
        }
        this.report(result, done, failed);
    }
}

export function createStashUi(container: interfaces.Container): StashUi {
    return new StashUiImpl(new StashServices(container), container.get(ShelfResourceResolver));
}
