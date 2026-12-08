import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ProjectService } from '@forge/projects/lib/electron-browser/project-service';
import { GitRepositoriesImpl } from '../browser/core/git-repositories.js';
import type { GitProjectIdProvider } from '../browser/core/git-project-id.js';

/** Coalesces bursts of status events (a checkout touches many files) into one report to main. */
const DIRTY_REPORT_DELAY_MS = 250;

/**
 * The blue dot on the project tab: reports `dirtyGit` (the project has uncommitted changes) to the
 * ProjectManager. Absent ProjectService (a standalone window) it does nothing.
 */
@injectable()
export class GitProjectsBridge implements FrontendApplicationContribution {

    @inject(GitRepositoriesImpl) protected readonly repositories!: GitRepositoriesImpl;
    @inject(ProjectService) @optional() protected readonly projects: ProjectService | undefined;

    protected timer: number | undefined;

    onStart(): void {
        if (!this.projects) {
            return;
        }
        this.repositories.onDidChangeStatus(() => this.schedule());
        this.repositories.onDidChangeRepositories(() => this.schedule());
    }

    protected schedule(): void {
        if (this.timer !== undefined) {
            return;
        }
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            this.projects?.setFlags({ dirtyGit: this.repositories.hasChanges })
                .catch(error => console.error('Forge git: could not report the project git flag', error));
        }, DIRTY_REPORT_DELAY_MS);
    }
}

/** Changelists are stored under the ProjectService id of this view. */
@injectable()
export class ProjectServiceIdProvider implements GitProjectIdProvider {

    @inject(ProjectService) @optional() protected readonly projects: ProjectService | undefined;

    projectId(): string | undefined {
        return this.projects?.projectId;
    }
}
