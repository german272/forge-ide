import { SingleTextInputDialog } from '@theia/core/lib/browser/dialogs';
import { Saveable } from '@theia/core/lib/browser/saveable';
import { QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditor } from '@theia/monaco/lib/browser/monaco-editor';
import { ForgeGitCommands } from '@forge/core';
import type { GitCommitRequest } from '../../common/git-protocol.js';
import {
    COMMIT_CHECK_TODO_PREFERENCE, COMMIT_OPTIMIZE_IMPORTS_PREFERENCE, COMMIT_REFORMAT_PREFERENCE, COMMIT_RUN_HOOKS_PREFERENCE
} from '../../common/git-preferences.js';
import type { GitOpenDiffArgs, GitPushDialogArgs } from '../git-frontend-api.js';
import { isListNameTaken, uniqueListName } from './changelist-ops.js';
import { confirmRollback, confirmWithList, showGitOutput } from './commit-dialogs.js';
import { CommitProgress, commitStepLabel } from './commit-progress.js';
import { buildCommitRequests, supportsPartialCommit } from './commit-request.js';
import type { HunkResolution } from './commit-selection-model.js';
import type { CommitServices } from './commit-services.js';
import { CommitTreeFile, UNVERSIONED_LIST_ID } from './commit-tree.js';

export interface CommitRunOptions {
    readonly message: string;
    readonly amend: boolean;
    readonly push: boolean;
}

/** Plain editor commands for the before-commit options (they act on the focused editor). */
const FORMAT_DOCUMENT_ACTION = 'editor.action.formatDocument';
const ORGANIZE_IMPORTS_ACTION = 'editor.action.organizeImports';

/** Actions of the Commit tool window: commit, rollback, changelist edits, diff / source navigation. */
export class CommitActions {

    constructor(protected readonly services: CommitServices) { }

    protected preference(name: string, fallback: boolean): boolean {
        const value = this.services.preferences.get<boolean>(name, fallback);
        return typeof value === 'boolean' ? value : fallback;
    }

    /** Files included (at least partly) in the next commit. */
    includedFiles(): CommitTreeFile[] {
        const { changelists, selection } = this.services;
        return changelists.files.filter(file => selection.isIncluded(file.path));
    }

    /**
     * Commits the included changes, one commit per repository. Returns true when everything was committed.
     * Failures (hook, stale hunks, git errors) are shown in a dialog with git's output. `progress` gets
     * every step; its Cancel stops between steps and kills a running `git commit` with its hooks.
     */
    async commit(options: CommitRunOptions, progress: CommitProgress = new CommitProgress()): Promise<boolean> {
        try {
            return await this.doCommit(options, progress);
        } finally {
            progress.finish();
        }
    }

    protected async doCommit(options: CommitRunOptions, progress: CommitProgress): Promise<boolean> {
        const { messages, repositories, selection, changelists } = this.services;
        let files = this.includedFiles();
        // Amend may only change the message of the last commit.
        const amendRepo = options.amend ? repositories.primary?.root : undefined;
        if (files.length === 0 && !amendRepo) {
            messages.info('Nothing to commit: select files in the Commit tool window.');
            return false;
        }
        const message = options.message.trim();
        if (!message) {
            messages.warn('Enter a commit message.');
            return false;
        }

        await this.runBeforeCommitActions(files, progress);
        if (progress.cancelled) {
            return this.cancelled(progress, 0);
        }
        // Formatting may have changed what is included (e.g. a file became unchanged).
        files = this.includedFiles();
        if (files.length === 0 && !amendRepo) {
            messages.info('Nothing to commit.');
            return false;
        }

        const server = repositories.server;
        const resolution = new Map<string, HunkResolution>();
        const partial = files.filter(file => selection.inclusion(file.path) === 'partial' && supportsPartialCommit(file.kind));
        if (partial.length > 0) {
            progress.step('Preparing the selected changes…');
        }
        await Promise.all(partial.map(async file => {
            const diff = await server.getFileDiff(file.repo, file.relPath);
            resolution.set(file.path, diff.binary ? 'all' : selection.resolveHunks(file.path, diff.hunks.map(hunk => hunk.id)));
        }));
        if (progress.cancelled) {
            return this.cancelled(progress, 0);
        }
        const commitOptions = { message, amend: options.amend, runHooks: this.preference(COMMIT_RUN_HOOKS_PREFERENCE, true) };
        const requests = buildCommitRequests(files, path => resolution.get(path) ?? 'all', commitOptions);
        if (requests.length === 0 && amendRepo) {
            requests.push({ repo: amendRepo, files: [], ...commitOptions });
        }
        if (requests.length === 0) {
            messages.info('Nothing to commit.');
            return false;
        }

        if (this.preference(COMMIT_CHECK_TODO_PREFERENCE, false)) {
            progress.step('Checking TODO…');
            if (!(await this.confirmTodos(requests)) || progress.cancelled) {
                return progress.cancelled ? this.cancelled(progress, 0) : false;
            }
        }

        let committedFiles = 0;
        for (const request of requests) {
            const repoName = repositories.repositories.find(repository => repository.root === request.repo)?.name ?? request.repo;
            if (progress.cancelled) {
                return this.cancelled(progress, committedFiles, message);
            }
            progress.step(commitStepLabel(request.runHooks, requests.length > 1 ? repoName : undefined), () => {
                server.cancelCommit(request.repo).catch(error => console.warn('Forge git: could not cancel the commit', error));
            });
            const result = await server.commit(request);
            if (!result.ok) {
                if (result.cancelled || progress.cancelled) {
                    return this.cancelled(progress, committedFiles, message);
                }
                progress.finish('failed');
                if (result.hookFailed) {
                    await showGitOutput('Commit Failed', `A git hook rejected the commit in ${repoName}.`, result.error);
                } else if (result.staleHunks && result.staleHunks.length > 0) {
                    await showGitOutput('Commit Failed',
                        `The selected changes are out of date (the files changed after the changes were picked). Review them and commit again.`,
                        result.staleHunks.join('\n'));
                } else {
                    await showGitOutput('Commit Failed', `git could not commit in ${repoName}.`, result.error);
                }
                if (committedFiles > 0) {
                    changelists.addMessage(message);
                }
                return false;
            }
            committedFiles += request.files.length;
        }
        progress.finish('committed');

        changelists.addMessage(message);
        const repo = requests[0].repo;
        const branch = repositories.getStatus(repo)?.branch.head;
        const target = requests.length > 1 ? `${requests.length} repositories` : branch ? `'${branch}'` : 'HEAD';
        const noun = committedFiles === 1 ? 'file' : 'files';
        messages.info(options.amend ? `Amended the last commit with ${committedFiles} ${noun} on ${target}.` : `Committed ${committedFiles} ${noun} to ${target}.`);
        repositories.refreshAll().catch(error => console.warn('Forge git: could not refresh after the commit', error));
        if (options.push) {
            const args: GitPushDialogArgs = { repo };
            await this.services.commands.executeCommand(ForgeGitCommands.PUSH, args);
        }
        return true;
    }

    /** Cancel: nothing more is committed; repositories committed before the cancel keep their commit. */
    protected cancelled(progress: CommitProgress, committedFiles: number, message?: string): false {
        progress.finish('cancelled');
        if (committedFiles > 0 && message) {
            this.services.changelists.addMessage(message);
            this.services.repositories.refreshAll().catch(error => console.warn('Forge git: could not refresh after the commit', error));
            this.services.messages.info('Commit cancelled: the remaining repositories were not committed.');
        } else {
            this.services.messages.info('Commit cancelled: nothing was committed.');
        }
        return false;
    }

    protected async confirmTodos(requests: readonly GitCommitRequest[]): Promise<boolean> {
        const server = this.services.repositories.server;
        const found = (await Promise.all(requests.map(async request => {
            const todos = await server.findTodos(request.repo, request.files);
            return todos.map(todo => `${todo.path}:${todo.line}  ${todo.text.trim()}`);
        }))).flat();
        if (found.length === 0) {
            return true;
        }
        return confirmWithList('TODO in Changes', `The changes add ${found.length} TODO / FIXME line${found.length === 1 ? '' : 's'}. Commit anyway?`, found, 'Commit');
    }

    /** Reformat code / Optimize imports for the committed files open in editors, then save them. */
    protected async runBeforeCommitActions(files: readonly CommitTreeFile[], progress: CommitProgress): Promise<void> {
        const reformat = this.preference(COMMIT_REFORMAT_PREFERENCE, false);
        const organize = this.preference(COMMIT_OPTIMIZE_IMPORTS_PREFERENCE, false);
        if (!reformat && !organize) {
            return;
        }
        progress.step(reformat && organize ? 'Optimizing imports and reformatting code…' : reformat ? 'Reformatting code…' : 'Optimizing imports…');
        const paths = new Set(files.filter(file => file.kind !== 'deleted').map(file => file.path));
        for (const widget of this.services.editors.all) {
            if (progress.cancelled) {
                break;
            }
            const uri = widget.getResourceUri();
            if (!uri || uri.scheme !== 'file' || !paths.has(uri.path.fsPath())) {
                continue;
            }
            const editor = MonacoEditor.get(widget);
            if (!editor) {
                continue;
            }
            try {
                if (organize) {
                    await editor.getControl().getAction(ORGANIZE_IMPORTS_ACTION)?.run();
                }
                if (reformat) {
                    await editor.getControl().getAction(FORMAT_DOCUMENT_ACTION)?.run();
                }
                const saveable = Saveable.get(widget);
                if (saveable?.dirty) {
                    await saveable.save();
                }
            } catch (error) {
                console.warn(`Forge git: before-commit actions failed for ${uri.path.fsPath()}`, error);
            }
        }
        if (paths.size > 0) {
            await this.services.repositories.refreshFiles(Array.from(paths));
        }
    }

    /** Message of HEAD in the repository (Amend). */
    headMessage(repo: string): Promise<string | undefined> {
        return this.services.repositories.server.getHeadMessage(repo);
    }

    // ------------------------------------------------------------------ files

    async rollback(files: readonly CommitTreeFile[]): Promise<void> {
        const tracked = files.filter(file => file.listId !== UNVERSIONED_LIST_ID);
        if (tracked.length === 0) {
            return;
        }
        const added = tracked.filter(file => file.kind === 'added').length;
        const choice = await confirmRollback(tracked.map(file => this.displayPath(file)), added);
        if (!choice) {
            return;
        }
        const server = this.services.repositories.server;
        for (const [repo, repoFiles] of groupByRepo(tracked)) {
            const paths = repoFiles.flatMap(file => file.origPath && file.kind === 'renamed' ? [file.relPath, file.origPath] : [file.relPath]);
            const result = await server.rollback(repo, paths, { deleteAdded: choice.deleteAdded });
            if (!result.ok) {
                await showGitOutput('Rollback Failed', 'git could not roll back the changes.', result.error ?? result.output);
                return;
            }
        }
    }

    async addToVcs(files: readonly CommitTreeFile[]): Promise<void> {
        const unversioned = files.filter(file => file.listId === UNVERSIONED_LIST_ID);
        const server = this.services.repositories.server;
        for (const [repo, repoFiles] of groupByRepo(unversioned)) {
            const result = await server.add(repo, repoFiles.map(file => file.relPath));
            if (!result.ok) {
                await showGitOutput('Add to VCS Failed', 'git could not add the files.', result.error ?? result.output);
                return;
            }
        }
    }

    async openDiff(file: CommitTreeFile, preserveFocus: boolean): Promise<void> {
        const args: GitOpenDiffArgs = {
            repo: file.repo,
            path: file.relPath,
            ...(file.origPath ? { origPath: file.origPath } : {}),
            preserveFocus
        };
        await this.services.commands.executeCommand(ForgeGitCommands.OPEN_DIFF, args);
    }

    async openSource(file: CommitTreeFile, preserveFocus = false): Promise<void> {
        if (file.kind === 'deleted') {
            await this.openDiff(file, preserveFocus);
            return;
        }
        await this.services.editors.open(URI.fromFilePath(file.path), { mode: preserveFocus ? 'reveal' : 'activate' });
    }

    displayPath(file: CommitTreeFile): string {
        return this.services.repositories.repositories.length > 1 ? `${file.repoName}/${file.relPath}` : file.relPath;
    }

    // ------------------------------------------------------------------ changelists

    protected async askListName(title: string, initialValue: string, exceptId?: string): Promise<string | undefined> {
        const data = this.services.changelists.data;
        const dialog = new SingleTextInputDialog({
            title,
            initialValue,
            initialSelectionRange: { start: 0, end: initialValue.length },
            confirmButtonLabel: 'OK',
            validate: input => {
                if (!input.trim()) {
                    return 'Enter a name.';
                }
                return isListNameTaken(data, input, exceptId) ? 'A changelist with this name already exists.' : '';
            }
        });
        const name = await dialog.open();
        return name?.trim() || undefined;
    }

    async newChangelist(files: readonly string[] = []): Promise<string | undefined> {
        const name = await this.askListName('New Changelist', uniqueListName(this.services.changelists.data, 'New Changelist'));
        if (!name) {
            return undefined;
        }
        return this.services.changelists.create(name, { files });
    }

    async moveToChangelist(files: readonly string[]): Promise<void> {
        if (files.length === 0) {
            return;
        }
        const { changelists, quickInput } = this.services;
        const current = new Set(files.map(file => changelists.fileOf(file)?.listId));
        const NEW_ID = '\u0000new';
        const items: (QuickPickItem & { readonly listId: string })[] = changelists.data.lists
            .filter(list => !(current.size === 1 && current.has(list.id)))
            .map(list => ({ label: list.name, listId: list.id, description: list.id === changelists.data.activeId ? 'active' : undefined }));
        items.push({ label: 'New Changelist…', listId: NEW_ID });
        const picked = await quickInput.showQuickPick(items, { placeholder: `Move ${files.length === 1 ? 'the file' : `${files.length} files`} to changelist` });
        if (!picked) {
            return;
        }
        if (picked.listId === NEW_ID) {
            await this.newChangelist(files);
        } else {
            changelists.move(files, picked.listId);
        }
    }

    async renameChangelist(id: string): Promise<void> {
        const list = this.services.changelists.data.lists.find(item => item.id === id);
        if (!list) {
            return;
        }
        const name = await this.askListName('Rename Changelist', list.name, id);
        if (name) {
            this.services.changelists.rename(id, name);
        }
    }

    async deleteChangelist(id: string): Promise<void> {
        const { changelists } = this.services;
        const list = changelists.data.lists.find(item => item.id === id);
        if (!list || changelists.data.lists.length <= 1) {
            return;
        }
        const files = changelists.files.filter(file => file.listId === id);
        if (files.length > 0) {
            const target = id === changelists.data.activeId ? 'the default changelist' : 'the active changelist';
            const confirmed = await confirmWithList('Delete Changelist',
                `Delete '${list.name}'? Its ${files.length === 1 ? 'file moves' : `${files.length} files move`} to ${target}.`,
                files.map(file => this.displayPath(file)), 'Delete');
            if (!confirmed) {
                return;
            }
        }
        changelists.delete(id);
    }
}

function groupByRepo(files: readonly CommitTreeFile[]): Map<string, CommitTreeFile[]> {
    const result = new Map<string, CommitTreeFile[]>();
    for (const file of files) {
        const list = result.get(file.repo) ?? [];
        list.push(file);
        result.set(file.repo, list);
    }
    return result;
}
