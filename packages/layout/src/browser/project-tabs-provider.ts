import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { projectColorToken, projectDisplayName } from '../common/project-tabs-model.js';

export interface ProjectTab {
    readonly id: string;
    readonly name: string;
    /** CSS variable of the avatar colour, e.g. `--forge-accent`. */
    readonly colorToken: string;
    /** Avatar letters (Recent Projects' abbreviation, e.g. SA); default: the first letter of the name. */
    readonly avatar?: string;
    readonly active: boolean;
    /** Uncommitted changes (blue dot). */
    readonly dirty: boolean;
    /** A background command failed (red dot). */
    readonly failed: boolean;
    readonly tooltip: string;
    /** Stage 4: a hibernated project's avatar is translucent. Undefined = active/warm look. */
    readonly state?: 'active' | 'warm' | 'hibernated';
    /** Stage 4: a command runs in one of the project's terminals (closing asks for confirmation). */
    readonly busy?: boolean;
}

/**
 * Source of the project tabs in the title bar. Stage 1 has one tab for the current workspace
 * ({@link WorkspaceProjectTabsProvider}); stage 4 rebinds this to the ProjectManager with
 * several projects, ordering, closing and indicators.
 */
export const ProjectTabsProvider = Symbol('ProjectTabsProvider');
export interface ProjectTabsProvider {
    readonly onDidChange: Event<void>;
    getTabs(): readonly ProjectTab[];
    /** `startedAt`: epoch ms of the user action (performance.timeOrigin + event.timeStamp), for the switch measure. */
    activate(id: string, startedAt?: number): void;
    /** Undefined when projects cannot be closed from a tab yet. Confirms running processes itself. */
    close?(id: string): void;
    /** Drag-and-drop reordering: moves the tab to `toIndex` (0-based, current order). Undefined = no reordering. */
    move?(id: string, toIndex: number): void;
}

@injectable()
export class WorkspaceProjectTabsProvider implements ProjectTabsProvider {

    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        this.workspaceService.onWorkspaceChanged(() => this.onDidChangeEmitter.fire());
        this.workspaceService.onWorkspaceLocationChanged(() => this.onDidChangeEmitter.fire());
    }

    getTabs(): readonly ProjectTab[] {
        const workspace = this.workspaceService.workspace;
        if (!workspace) {
            return [];
        }
        const id = workspace.resource.toString();
        return [{
            id,
            name: projectDisplayName(workspace.resource.path.base, workspace.isDirectory),
            colorToken: projectColorToken(id),
            active: true,
            // Stage 5 (git) and stage 3 (terminals) feed these.
            dirty: false,
            failed: false,
            tooltip: workspace.resource.path.fsPath()
        }];
    }

    activate(): void {
        // A single project is always active.
    }
}
