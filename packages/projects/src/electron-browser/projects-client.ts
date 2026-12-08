import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { ActivationInfo, OpenUriRequest, ProjectsClient, ProjectsSnapshot } from '../common/projects-protocol.js';

/** Receives main's calls for this view and turns them into events. */
@injectable()
export class ProjectsClientImpl implements ProjectsClient {

    protected readonly onDidChangeProjectsEmitter = new Emitter<ProjectsSnapshot>();
    readonly onDidChangeProjectsEvent: Event<ProjectsSnapshot> = this.onDidChangeProjectsEmitter.event;

    protected readonly onDidActivateEmitter = new Emitter<ActivationInfo>();
    readonly onDidActivateEvent: Event<ActivationInfo> = this.onDidActivateEmitter.event;

    protected readonly onOpenUriEmitter = new Emitter<OpenUriRequest>();
    readonly onOpenUriEvent: Event<OpenUriRequest> = this.onOpenUriEmitter.event;

    /** Set by ProjectLifecycle: stores layout, terminals and pending storage writes. */
    flushHandler: (() => Promise<void>) | undefined;

    onDidChangeProjects(snapshot: ProjectsSnapshot): void {
        this.onDidChangeProjectsEmitter.fire(snapshot);
    }

    onDidActivate(info: ActivationInfo): void {
        this.onDidActivateEmitter.fire(info);
    }

    async flushState(): Promise<void> {
        await this.flushHandler?.();
    }

    openUri(request: OpenUriRequest): void {
        this.onOpenUriEmitter.fire(request);
    }
}
