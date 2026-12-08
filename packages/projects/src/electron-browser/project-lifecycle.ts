import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplication } from '@theia/core/lib/browser/frontend-application';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { open, OpenerOptions, OpenerService } from '@theia/core/lib/browser/opener-service';
import { ShellLayoutRestorer } from '@theia/core/lib/browser/shell/shell-layout-restorer';
import URI from '@theia/core/lib/common/uri';
import { OpenUriRequest, ProjectsSnapshot } from '../common/projects-protocol.js';
import { ProjectService } from './project-service.js';
import { ProjectMemoryReclaimer } from './project-memory.js';
import { ProjectStorageService } from './project-storage-service.js';
import { ProjectTerminals } from './project-terminal.js';
import { ProjectsClientImpl } from './projects-client.js';

/** `window.__forgeProjectsTest` in every project view (e2e, benchmarks). */
export interface ForgeProjectsTestHook {
    readonly projectId: string;
    snapshot(): ProjectsSnapshot | undefined;
    /** Same as main's flushState: layout, terminals, pending storage writes. */
    flush(): Promise<void>;
    /** Resolves once the shared renderer's garbage collection after the last switch/wake is done. */
    memorySettled(): Promise<void>;
}

/**
 * The view's side of hibernation and window close (flushState), files handed over by other views
 * (openUri / pendingOpen), and the test hook.
 */
@injectable()
export class ProjectLifecycle implements FrontendApplicationContribution {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(ProjectsClientImpl) protected readonly client!: ProjectsClientImpl;
    @inject(ProjectStorageService) protected readonly storage!: ProjectStorageService;
    @inject(ProjectTerminals) protected readonly terminals!: ProjectTerminals;
    @inject(ShellLayoutRestorer) protected readonly layoutRestorer!: ShellLayoutRestorer;
    @inject(FrontendApplicationStateService) protected readonly appState!: FrontendApplicationStateService;
    @inject(OpenerService) protected readonly openerService!: OpenerService;
    @inject(ProjectMemoryReclaimer) protected readonly memory!: ProjectMemoryReclaimer;

    protected app: FrontendApplication | undefined;

    initialize(): void {
        this.client.flushHandler = () => this.flush();
        this.projects.onOpenUri(request => this.openWhenReady(request));
        // Cast instead of a global declaration: main declares its own `globalThis.__forgeProjectsTest` type in this package.
        (window as unknown as { __forgeProjectsTest?: ForgeProjectsTestHook }).__forgeProjectsTest = {
            projectId: this.projects.projectId,
            snapshot: () => this.projects.snapshot,
            flush: () => this.flush(),
            memorySettled: () => this.memory.settled()
        };
    }

    onStart(app: FrontendApplication): void {
        this.app = app;
        this.projects.hello().then(result => {
            if (result.pendingOpen) {
                this.openWhenReady(result.pendingOpen);
            }
        }, () => { /* reported by ProjectService */ });
    }

    onStop(): void {
        // Reload or window close without main asking first: best effort, Theia stored the layout just before.
        this.storage.flush();
    }

    /** Stores the shell layout and terminal state, releases warm shells, sends pending storage writes. */
    async flush(): Promise<void> {
        const state = this.appState.state;
        // Before the layout is restored the shell is empty: storing it would wipe the saved layout.
        if (this.app && (state === 'initialized_layout' || state === 'ready')) {
            this.layoutRestorer.storeLayout(this.app);
        }
        try {
            this.terminals.flushState();
            await this.terminals.releaseWarm();
        } catch (error) {
            console.error('Forge: could not store the terminal state', error);
        }
        await this.storage.flush();
    }

    protected async openWhenReady(request: OpenUriRequest): Promise<void> {
        try {
            await this.appState.reachedState('ready');
            const position = request.selection;
            // EditorOpenerOptions shape, without depending on @theia/editor.
            const options: OpenerOptions & { readonly selection?: object } = position ? { selection: { start: position, end: position } } : {};
            await open(this.openerService, new URI(request.uri), options);
        } catch (error) {
            console.error('Forge: could not open the file handed over by another project', error);
        }
    }
}
