import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import {
    ActivationInfo, HelloResult, OpenProjectOptions, OpenUriRequest, ProjectFlagsUpdate, ProjectInfo, ProjectsServer,
    ProjectsSettings, ProjectsSnapshot
} from '../common/projects-protocol.js';
import { changedFlags, ProjectFlags, workspaceRootFromHash } from './project-paths.js';
import { ProjectsClientImpl } from './projects-client.js';

/** Id of the project this view shows (from `?forgeProject=`). */
export const ProjectId = Symbol('ProjectId');

/** Epoch ms now, comparable across views (each view has its own performance.timeOrigin). */
export function epochNow(): number {
    return performance.timeOrigin + performance.now();
}

/** Epoch ms of a DOM event (event.timeStamp is relative to this view's time origin). */
export function epochOfEvent(event: { readonly timeStamp: number }): number {
    return performance.timeOrigin + event.timeStamp;
}

/**
 * Facade of the ProjectManager (Electron main) for this view: its own project id, the snapshot of
 * all projects, actions and flag reporting. Sends `hello` as soon as it is created: storage reads
 * wait for its stored state.
 */
@injectable()
export class ProjectService {

    @inject(ProjectId) readonly projectId!: string;
    @inject(ProjectsServer) protected readonly server!: ProjectsServer;
    @inject(ProjectsClientImpl) protected readonly client!: ProjectsClientImpl;

    /** Workspace root from the URL hash, known before Theia's WorkspaceService resolves. */
    readonly initialRoot: string = workspaceRootFromHash(window.location.hash);

    protected current: ProjectsSnapshot | undefined;
    protected helloResult: Promise<HelloResult> | undefined;
    protected changedDuringHello = false;
    protected readonly sentFlags: Partial<ProjectFlags> = {};
    protected lastSettings: string | undefined;

    protected readonly onDidChangeEmitter = new Emitter<ProjectsSnapshot>();
    /** The snapshot changed (tabs, states, flags, recent). */
    readonly onDidChange: Event<ProjectsSnapshot> = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        this.client.onDidChangeProjectsEvent(snapshot => {
            this.changedDuringHello = true;
            this.update(snapshot);
        });
        this.hello().catch(error => console.error('Forge: project hello failed', error));
    }

    /** First call to main for this view (memoized): binds the connection, returns snapshot + stored state. */
    hello(): Promise<HelloResult> {
        if (!this.helloResult) {
            this.changedDuringHello = false;
            this.helloResult = this.server.hello(this.projectId, this.initialRoot).then(result => {
                this.update(result.snapshot);
                if (this.changedDuringHello) {
                    // A broadcast crossed the reply: ask once more which one is the latest.
                    this.server.getSnapshot().then(snapshot => this.update(snapshot), () => { /* keep the last one */ });
                }
                return result;
            });
            this.helloResult.catch(() => this.helloResult = undefined);
        }
        return this.helloResult;
    }

    get onDidActivate(): Event<ActivationInfo> {
        return this.client.onDidActivateEvent;
    }

    get onOpenUri(): Event<OpenUriRequest> {
        return this.client.onOpenUriEvent;
    }

    get snapshot(): ProjectsSnapshot | undefined {
        return this.current;
    }

    /** This view's project in the snapshot. */
    get project(): ProjectInfo | undefined {
        return this.current?.projects.find(project => project.id === this.projectId);
    }

    /** Root folder of this view's project ('' while unknown). */
    get root(): string {
        return this.project?.root || this.initialRoot;
    }

    /** This view is the visible one. */
    get isActive(): boolean {
        return this.current?.activeId === this.projectId;
    }

    getProject(id: string): ProjectInfo | undefined {
        return this.current?.projects.find(project => project.id === id);
    }

    open(path: string, options?: OpenProjectOptions): Promise<string | undefined> {
        return this.server.open(path, options);
    }

    activate(projectId: string, startedAt: number): Promise<void> {
        return this.server.activate(projectId, startedAt);
    }

    cycle(direction: 1 | -1, startedAt: number): Promise<void> {
        return this.server.cycle(direction, startedAt);
    }

    switchTo(index: number, startedAt: number): Promise<void> {
        return this.server.switchTo(index, startedAt);
    }

    /** Main asks the project's view about unsaved editors; false = cancelled. */
    close(projectId: string): Promise<boolean> {
        return this.server.close(projectId);
    }

    hibernate(projectId: string): Promise<void> {
        return this.server.hibernate(projectId);
    }

    move(projectId: string, toIndex: number): Promise<void> {
        return this.server.move(projectId, toIndex);
    }

    openInProject(projectId: string, request: OpenUriRequest, startedAt: number): Promise<void> {
        return this.server.openInProject(projectId, request, startedAt);
    }

    removeRecent(root: string): Promise<void> {
        return this.server.removeRecent(root);
    }

    reportCommandFailed(projectRoot: string): Promise<void> {
        return this.server.reportCommandFailed(projectRoot);
    }

    setStateEntries(entries: Readonly<Record<string, unknown>>): Promise<void> {
        return this.server.setStateEntries(this.projectId, entries);
    }

    /** Reports this project's flags; only values that changed since the last report are sent. */
    async setFlags(flags: ProjectFlagsUpdate): Promise<void> {
        await this.hello();
        const changes = changedFlags(this.sentFlags, flags);
        if (!changes) {
            return;
        }
        Object.assign(this.sentFlags, changes);
        await this.server.setFlags(this.projectId, changes);
    }

    /** Sends the projects preferences to main (the caller makes sure this view is the active one). */
    async configure(settings: ProjectsSettings): Promise<void> {
        const key = JSON.stringify(settings);
        if (key === this.lastSettings) {
            return;
        }
        this.lastSettings = key;
        await this.server.configure(settings);
    }

    protected update(snapshot: ProjectsSnapshot): void {
        this.current = snapshot;
        this.onDidChangeEmitter.fire(snapshot);
    }
}
