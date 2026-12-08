import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { StatusBar, StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { TitleBarBranchProvider, TitleBarBranchState } from '@forge/layout/lib/browser/title-bar-branch';
import { GitRepositories } from '../git-frontend-api.js';
import { BranchIndicator, branchIndicator } from './branch-model.js';
import { GIT_BRANCH_STATUS_ID, GIT_BRANCH_STATUS_PRIORITY } from './branches-api.js';
import { BranchesUiLoader } from './branches-ui-loader.js';

/**
 * The current branch of the primary repository in the title bar (`⎇ main ↑1 ↓2 ▾`, through layout's
 * TitleBarBranchProvider) and in the status bar. Hidden when the project is not under git. Tiny and
 * eager; a click loads the branches popup chunk.
 */
@injectable()
export class BranchIndicatorService implements TitleBarBranchProvider, FrontendApplicationContribution {

    @inject(GitRepositories) protected readonly repositories!: GitRepositories;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(BranchesUiLoader) protected readonly ui!: BranchesUiLoader;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;
    protected readonly toDispose = new DisposableCollection(this.onDidChangeEmitter);
    protected indicator: BranchIndicator | undefined;
    protected statusShown = false;

    get state(): TitleBarBranchState | undefined {
        const indicator = this.indicator;
        return indicator && { label: indicator.label, ahead: indicator.ahead, behind: indicator.behind, tooltip: indicator.tooltip };
    }

    onStart(): void {
        this.toDispose.push(this.repositories.onDidChangeRepositories(() => this.refresh()));
        this.toDispose.push(this.repositories.onDidChangeStatus(status => {
            if (status.repo === this.repositories.primary?.root) {
                this.refresh();
            }
        }));
        this.refresh();
    }

    onStop(): void {
        this.toDispose.dispose();
    }

    open(anchor: HTMLElement): void {
        this.ui.togglePopup({ anchor }).catch(error => console.error('Forge: could not open the branches popup', error));
    }

    protected refresh(): void {
        const repo = this.repositories.primary;
        const next = repo ? branchIndicator(repo, this.repositories.getStatus(repo.root)) : undefined;
        const previous = this.indicator;
        if (previous?.label === next?.label && previous?.ahead === next?.ahead && previous?.behind === next?.behind
            && previous?.tooltip === next?.tooltip && (previous === undefined) === (next === undefined)) {
            return;
        }
        this.indicator = next;
        this.updateStatusBar(next);
        this.onDidChangeEmitter.fire();
    }

    protected updateStatusBar(indicator: BranchIndicator | undefined): void {
        if (!indicator) {
            if (this.statusShown) {
                this.statusShown = false;
                this.statusBar.removeElement(GIT_BRANCH_STATUS_ID).catch(error => console.error('Forge: status bar', error));
            }
            return;
        }
        this.statusShown = true;
        this.statusBar.setElement(GIT_BRANCH_STATUS_ID, {
            name: 'Git Branch',
            text: indicator.statusText,
            tooltip: `${indicator.tooltip}\n\nClick to open the branches popup`,
            alignment: StatusBarAlignment.RIGHT,
            priority: GIT_BRANCH_STATUS_PRIORITY,
            className: 'forge-git-branch-status',
            accessibilityInformation: { label: `Git branch ${indicator.label}`, role: 'button' },
            onclick: () => {
                const anchor = document.getElementById(`status-bar-${GIT_BRANCH_STATUS_ID}`) ?? undefined;
                this.ui.togglePopup({ anchor }).catch(error => console.error('Forge: could not open the branches popup', error));
            }
        }).catch(error => console.error('Forge: status bar', error));
    }
}
