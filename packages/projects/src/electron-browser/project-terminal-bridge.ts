import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { Saveable } from '@theia/core/lib/browser/saveable';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { Widget } from '@theia/core/lib/browser/widgets/widget';
import { Disposable } from '@theia/core/lib/common/disposable';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ProjectsSnapshot } from '../common/projects-protocol.js';
import { samePath } from './project-paths.js';
import { ProjectService } from './project-service.js';
import { ProjectTerminals, TerminalCommandFinished } from './project-terminal.js';

const DIRTY_REPORT_DELAY_MS = 250;

/**
 * Flags this view reports to main: `busy` (a terminal command or a clone runs — no auto-sleep,
 * closing asks), `dirtyEditors` (unsaved editors — no auto-sleep), and, while this view is the
 * active one, failed commands of other projects (the red dot on their tabs; hibernated projects
 * have no view of their own to report it).
 */
@injectable()
export class ProjectTerminalBridge implements FrontendApplicationContribution {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(ProjectTerminals) protected readonly terminals!: ProjectTerminals;
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    protected readonly dirtyListeners = new Map<Widget, Disposable>();
    protected dirtyTimer: number | undefined;
    protected tabRoots: Map<string, string> | undefined;

    onStart(): void {
        const reportBusy = () => this.report({ busy: this.terminals.busy });
        this.terminals.onDidChangeTerminals(reportBusy);
        this.terminals.onDidChangeBusy(reportBusy);
        this.terminals.onDidFinishAnyCommand(event => this.onCommandFinished(event));
        reportBusy();

        this.projects.onDidChange(snapshot => this.stopClosedProjects(snapshot));

        this.shell.widgets.forEach(widget => this.watchDirty(widget));
        this.shell.onDidAddWidget(widget => {
            this.watchDirty(widget);
            this.scheduleDirtyReport();
        });
        this.shell.onDidRemoveWidget(widget => {
            this.dirtyListeners.get(widget)?.dispose();
            this.dirtyListeners.delete(widget);
            this.scheduleDirtyReport();
        });
        this.scheduleDirtyReport();
    }

    protected onCommandFinished(event: TerminalCommandFinished): void {
        // Only the visible view reports, so every failure is reported once. An unknown exit code is not a failure.
        if (!this.projects.isActive || event.own || !event.projectRoot) {
            return;
        }
        if (typeof event.exitCode !== 'number' || event.exitCode === 0) {
            return;
        }
        const ownRoots = [this.projects.root, ...this.workspaceService.tryGetRoots().map(root => root.resource.path.fsPath())];
        const failedRoot = event.projectRoot;
        if (ownRoots.some(root => samePath(root, failedRoot))) {
            return;
        }
        this.projects.reportCommandFailed(failedRoot).catch(error => console.error('Forge: could not report a failed command', error));
    }

    /**
     * The active view stops the shells of projects that left the tab bar (closed). The view that
     * started the close does it too, but when a project closes its own tab its view is gone right after.
     */
    protected stopClosedProjects(snapshot: ProjectsSnapshot): void {
        const previous = this.tabRoots;
        this.tabRoots = new Map(snapshot.projects.map(project => [project.id, project.root]));
        if (!previous || snapshot.activeId !== this.projects.projectId) {
            return;
        }
        for (const [id, root] of previous) {
            if (root && !this.tabRoots.has(id) && !snapshot.projects.some(project => samePath(project.root, root))) {
                this.terminals.killProject(root).catch(error => console.error('Forge: could not stop the terminals of a closed project', error));
            }
        }
    }

    protected watchDirty(widget: Widget): void {
        if (this.dirtyListeners.has(widget)) {
            return;
        }
        const saveable = Saveable.get(widget);
        if (saveable) {
            this.dirtyListeners.set(widget, saveable.onDirtyChanged(() => this.scheduleDirtyReport()));
        }
    }

    protected scheduleDirtyReport(): void {
        if (this.dirtyTimer === undefined) {
            this.dirtyTimer = window.setTimeout(() => {
                this.dirtyTimer = undefined;
                this.report({ dirtyEditors: this.shell.widgets.some(widget => Saveable.isDirty(widget)) });
            }, DIRTY_REPORT_DELAY_MS);
        }
    }

    protected report(flags: { busy?: boolean; dirtyEditors?: boolean }): void {
        this.projects.setFlags(flags).catch(error => console.error('Forge: could not report project flags', error));
    }
}
