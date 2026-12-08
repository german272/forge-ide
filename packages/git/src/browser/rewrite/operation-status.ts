import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { StatusBar, StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import type { GitRepository } from '../../common/git-protocol.js';
import { GitOperationBanner, GitOperationBannerState, GitRepositories } from '../git-frontend-api.js';
import {
    REWRITE_OPERATION_MENU_COMMAND, REWRITE_OPERATION_STATUS_ID, RebaseProgress, canSkip, isRewriteOperation, operationStatusText, operationTitle,
    parseRebaseProgress
} from './rewrite-api.js';

/** Left side, next to the other git items. */
const STATUS_PRIORITY = 200;
const UPDATE_DELAY_MS = 100;

/**
 * While a merge, rebase, cherry-pick or revert is in progress (status.operation) the status bar shows
 * «Rebasing main (2/5)»; a click opens Continue / Skip / Abort. The rebase progress comes from the git dir
 * (rebase-merge/msgnum + end), read only while a rebase is in progress.
 */
@injectable()
export class RewriteOperationStatus implements FrontendApplicationContribution, GitOperationBanner {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(FileService) protected readonly files!: FileService;

    protected readonly toDispose = new DisposableCollection();
    protected timer: ReturnType<typeof setTimeout> | undefined;
    protected shownKey: string | undefined;
    protected generation = 0;
    protected bannerState: GitOperationBannerState | undefined;
    protected readonly onDidChangeEmitter = new Emitter<void>();
    /** GitOperationBanner: the banner over the Commit tool window follows the status bar item. */
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    get state(): GitOperationBannerState | undefined {
        return this.bannerState;
    }

    protected setBanner(state: GitOperationBannerState | undefined): void {
        const same = state === this.bannerState
            || (state !== undefined && this.bannerState !== undefined && state.repo === this.bannerState.repo
                && state.text === this.bannerState.text && state.canSkip === this.bannerState.canSkip);
        if (!same) {
            this.bannerState = state;
            this.onDidChangeEmitter.fire();
        }
    }

    onStart(): void {
        this.toDispose.push(this.repositories.onDidChangeStatus(() => this.schedule()));
        this.toDispose.push(this.repositories.onDidChangeRepositories(() => this.schedule()));
        this.schedule();
    }

    onStop(): void {
        clearTimeout(this.timer);
        this.toDispose.dispose();
    }

    protected schedule(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.update().catch(error => console.error('Forge: operation status', error)), UPDATE_DELAY_MS);
    }

    protected async update(): Promise<void> {
        const generation = ++this.generation;
        const primary = this.repositories.primary;
        const repositories = primary ? [primary, ...this.repositories.repositories.filter(r => r !== primary)] : this.repositories.repositories;
        const repo = repositories.find(r => isRewriteOperation(this.repositories.getStatus(r.root)?.operation));
        const status = repo ? this.repositories.getStatus(repo.root) : undefined;
        const operation = status?.operation;
        if (!repo || !status || !isRewriteOperation(operation)) {
            this.hide();
            return;
        }
        const progress = operation === 'rebase' ? await this.rebaseProgress(repo) : undefined;
        if (generation !== this.generation) {
            return;
        }
        const many = this.repositories.repositories.length > 1;
        const text = `${operationStatusText(operation, status.branch.head, progress)}${many ? ` · ${repo.name}` : ''}`;
        const actions = canSkip(operation) ? 'Continue, Skip or Abort' : 'Continue or Abort';
        this.setBanner({ repo: repo.root, text, canSkip: canSkip(operation) });
        const key = `${repo.root}\0${text}`;
        if (key === this.shownKey) {
            return;
        }
        this.shownKey = key;
        await this.statusBar.setElement(REWRITE_OPERATION_STATUS_ID, {
            name: `Git ${operationTitle(operation)} in Progress`,
            text: `$(warning) ${text}`,
            tooltip: `${text}\n\nClick to ${actions} the ${operationTitle(operation).toLowerCase()}`,
            alignment: StatusBarAlignment.LEFT,
            priority: STATUS_PRIORITY,
            className: 'forge-rewrite-operation-status',
            command: REWRITE_OPERATION_MENU_COMMAND,
            arguments: [repo.root],
            accessibilityInformation: { label: text, role: 'button' }
        });
    }

    protected hide(): void {
        this.setBanner(undefined);
        if (this.shownKey !== undefined) {
            this.shownKey = undefined;
            this.statusBar.removeElement(REWRITE_OPERATION_STATUS_ID).catch(error => console.error('Forge: status bar', error));
        }
    }

    protected async rebaseProgress(repo: GitRepository): Promise<RebaseProgress | undefined> {
        const read = async (...segments: string[]): Promise<string | undefined> => {
            try {
                return (await this.files.read(FileUri.create([repo.gitDir, ...segments].join('/')))).value;
            } catch {
                return undefined;
            }
        };
        const [mergeHead, msgnum, end] = await Promise.all([read('rebase-merge', 'head-name'), read('rebase-merge', 'msgnum'), read('rebase-merge', 'end')]);
        if (mergeHead !== undefined) {
            return parseRebaseProgress(mergeHead, msgnum, end);
        }
        const [applyHead, next, last] = await Promise.all([read('rebase-apply', 'head-name'), read('rebase-apply', 'next'), read('rebase-apply', 'last')]);
        return applyHead !== undefined ? parseRebaseProgress(applyHead, next, last) : undefined;
    }
}
