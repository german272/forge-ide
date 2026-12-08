import { inject, injectable } from '@theia/core/shared/inversify';
import { OpenerOptions, OpenHandler } from '@theia/core/lib/browser/opener-service';
import { MessageService } from '@theia/core/lib/common/message-service';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceOpenHandlerContribution, WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { OpenUriRequest } from '../common/projects-protocol.js';
import { findOwningProject, isPathInside } from './project-paths.js';
import { epochNow, ProjectService } from './project-service.js';

/** Above every editor and Theia's preferred default handler (100 000). */
const PROJECT_OPEN_PRIORITY = 1_000_000;

/**
 * Theia's Open Folder / Open Workspace / recent workspaces inside a project view open a project tab
 * (or switch to the tab that has the folder) instead of reloading the view or opening a window.
 */
@injectable()
export class ProjectWorkspaceOpenHandler implements WorkspaceOpenHandlerContribution {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(MessageService) protected readonly messages!: MessageService;

    canHandle(uri: URI): boolean {
        return uri.scheme === 'file';
    }

    async openWorkspace(uri: URI): Promise<void> {
        // WorkspaceService does not await this: report problems here.
        const path = uri.path.fsPath();
        try {
            if (!await this.projects.open(path, { startedAt: epochNow() })) {
                this.messages.warn(`Not a folder or workspace file: ${path}`);
            }
        } catch (error) {
            this.messages.error(`Could not open ${path}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

function selectionOf(options: OpenerOptions | undefined): OpenUriRequest['selection'] {
    const selection = (options as { readonly selection?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } } } | undefined)?.selection;
    const start = selection?.start;
    if (start && typeof start.line === 'number') {
        return { line: start.line, character: typeof start.character === 'number' ? start.character : 0 };
    }
    return undefined;
}

/**
 * A file of another open project (Go to Definition into a sibling repo, a terminal link, Search
 * Everywhere) opens in that project's tab instead of in this view.
 */
@injectable()
export class ProjectOpenHandler implements OpenHandler {

    readonly id = 'forge-projects-open-in-project';
    readonly label = 'Open in Its Project';

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;

    canHandle(uri: URI): number {
        return uri.scheme === 'file' && this.ownerOf(uri) ? PROJECT_OPEN_PRIORITY : -1;
    }

    async open(uri: URI, options?: OpenerOptions): Promise<undefined> {
        const owner = this.ownerOf(uri);
        if (owner) {
            await this.projects.openInProject(owner, { uri: uri.toString(), selection: selectionOf(options) }, epochNow());
        }
        return undefined;
    }

    /** Another open project that owns the file, when this project does not. */
    protected ownerOf(uri: URI): string | undefined {
        const path = uri.path.fsPath();
        const ownRoots = [this.projects.root, ...this.workspaceService.tryGetRoots().map(root => root.resource.path.fsPath())];
        if (ownRoots.some(root => isPathInside(path, root))) {
            return undefined;
        }
        const others = (this.projects.snapshot?.projects ?? []).filter(project => project.id !== this.projects.projectId);
        return findOwningProject(path, others);
    }
}
