import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ProjectTab, ProjectTabsProvider } from '@forge/layout/lib/browser/project-tabs-provider';
import { ProjectInfo, ProjectState } from '../common/projects-protocol.js';
import { projectAbbreviation } from '../common/recent-format.js';
import { epochNow, ProjectService } from './project-service.js';
import { ProjectTerminals } from './project-terminal.js';

const STATE_LABELS: Readonly<Record<ProjectState, string>> = {
    active: 'Active',
    warm: 'Open',
    hibernated: 'Sleeping — wakes up on click'
};

/** Title bar tabs from the ProjectManager snapshot (layout renders them). */
@injectable()
export class ForgeProjectTabsProvider implements ProjectTabsProvider {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(ProjectTerminals) protected readonly terminals!: ProjectTerminals;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    protected tabs: readonly ProjectTab[] = [];
    protected closing = new Set<string>();

    @postConstruct()
    protected init(): void {
        this.projects.onDidChange(() => {
            this.tabs = this.computeTabs();
            this.onDidChangeEmitter.fire();
        });
    }

    getTabs(): readonly ProjectTab[] {
        return this.tabs;
    }

    activate(id: string, startedAt: number = epochNow()): void {
        if (id === this.projects.snapshot?.activeId) {
            return;
        }
        this.projects.activate(id, startedAt).catch(error => console.error('Forge: could not activate the project', error));
    }

    close(id: string): void {
        this.closeProject(id).catch(error => console.error('Forge: could not close the project', error));
    }

    move(id: string, toIndex: number): void {
        this.projects.move(id, toIndex).catch(error => console.error('Forge: could not move the project tab', error));
    }

    /**
     * Closes a project tab: confirms running processes, lets main ask about unsaved editors, then stops
     * the project's terminals. Resolves true when the project was closed.
     */
    async closeProject(id: string): Promise<boolean> {
        const project = this.projects.getProject(id);
        if (!project || this.closing.has(id)) {
            return false;
        }
        this.closing.add(id);
        try {
            if (this.isBusy(project)) {
                const confirmed = await new ConfirmDialog({
                    title: 'Close Project',
                    msg: `Processes are running in '${project.name}'. Close the project and stop them?`,
                    ok: 'Close',
                    cancel: 'Cancel'
                }).open();
                if (!confirmed) {
                    return false;
                }
            }
            const closed = await this.projects.close(id);
            if (closed && project.root) {
                // Main stops them too; this covers shells that only this view knows about yet.
                this.terminals.killProject(project.root).catch(error => console.error('Forge: could not stop the project terminals', error));
            }
            return closed;
        } finally {
            this.closing.delete(id);
        }
    }

    protected isBusy(project: ProjectInfo): boolean {
        // Our own terminals are known first-hand; the snapshot may lag behind a just started command.
        return project.busy || (project.id === this.projects.projectId && this.terminals.busy);
    }

    protected computeTabs(): readonly ProjectTab[] {
        const snapshot = this.projects.snapshot;
        if (!snapshot) {
            return [];
        }
        return snapshot.projects.map(project => ({
            id: project.id,
            name: project.name,
            colorToken: project.color,
            avatar: projectAbbreviation(project.name),
            active: project.id === snapshot.activeId,
            dirty: project.dirtyGit,
            failed: project.failed,
            tooltip: this.tooltip(project),
            state: project.state,
            busy: project.busy
        }));
    }

    protected tooltip(project: ProjectInfo): string {
        const lines = [project.root || project.name, STATE_LABELS[project.state]];
        if (project.busy) {
            lines.push('A command is running');
        }
        if (project.failed) {
            lines.push('A background command failed');
        }
        if (project.dirtyGit) {
            lines.push('Uncommitted changes');
        }
        return lines.join('\n');
    }
}
