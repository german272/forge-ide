import type { RpcProxy } from '@theia/core/lib/common/messaging/proxy-factory';
import {
    HelloResult, OpenProjectOptions, OpenUriRequest, ProjectFlagsUpdate, ProjectsClient, ProjectsServer, ProjectsSettings, ProjectsSnapshot
} from '../common/projects-protocol.js';
import type { ProjectManager } from './project-manager.js';

/**
 * The main-process end of one view's RPC connection (one per Theia frontend). `hello` binds it to
 * the view's project; everything else delegates to the ProjectManager.
 */
export class ProjectsConnection implements ProjectsServer {

    /** Set by `hello`. */
    projectId: string | undefined;
    protected disposed = false;

    constructor(protected readonly manager: ProjectManager, readonly client: RpcProxy<ProjectsClient>) {
        manager.registerConnection(this);
        client.onDidCloseConnection(() => this.dispose());
    }

    get isDisposed(): boolean {
        return this.disposed;
    }

    hello(projectId: string, root: string): Promise<HelloResult> {
        return this.manager.hello(this, projectId, root);
    }

    async getSnapshot(): Promise<ProjectsSnapshot> {
        return this.manager.registry.snapshot();
    }

    open(path: string, options?: OpenProjectOptions): Promise<string | undefined> {
        return this.manager.open(path, options);
    }

    async activate(projectId: string, startedAt: number): Promise<void> {
        this.manager.activate(projectId, startedAt);
    }

    async cycle(direction: 1 | -1, startedAt: number): Promise<void> {
        this.manager.cycle(direction, startedAt);
    }

    async switchTo(index: number, startedAt: number): Promise<void> {
        this.manager.switchTo(index, startedAt);
    }

    close(projectId: string): Promise<boolean> {
        return this.manager.close(projectId);
    }

    hibernate(projectId: string): Promise<void> {
        return this.manager.hibernate(projectId);
    }

    async move(projectId: string, toIndex: number): Promise<void> {
        this.manager.move(projectId, toIndex);
    }

    async setFlags(projectId: string, flags: ProjectFlagsUpdate): Promise<void> {
        this.manager.setFlags(projectId, flags);
    }

    async reportCommandFailed(projectRoot: string): Promise<void> {
        this.manager.reportCommandFailed(projectRoot);
    }

    async configure(settings: ProjectsSettings): Promise<void> {
        this.manager.configure(settings);
    }

    async openInProject(projectId: string, request: OpenUriRequest, startedAt: number): Promise<void> {
        this.manager.openInProject(projectId, request, startedAt);
    }

    async removeRecent(root: string): Promise<void> {
        this.manager.removeRecent(root);
    }

    setStateEntries(projectId: string, entries: Readonly<Record<string, unknown>>): Promise<void> {
        return this.manager.setStateEntries(projectId, entries);
    }

    setClient(): void {
        // The client proxy is given to the constructor.
    }

    dispose(): void {
        if (!this.disposed) {
            this.disposed = true;
            this.manager.unregisterConnection(this);
        }
    }
}
