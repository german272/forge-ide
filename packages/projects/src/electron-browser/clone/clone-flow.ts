import { interfaces } from '@theia/core/shared/inversify';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickInputService } from '@theia/core/lib/common/quick-pick-service';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog/file-dialog-service';
import { CloneServer } from '../../common/clone-protocol.js';
import type { CloneClientImpl } from '../clone-client.js';
import { epochNow, ProjectService } from '../project-service.js';
import type { ProjectTerminals } from '../project-terminal.js';

export interface CloneFlowServices {
    readonly container: interfaces.Container;
    readonly projects: ProjectService;
    readonly cloneClient: CloneClientImpl;
    /** Counts running clones into this view's busy flag. */
    readonly terminals: ProjectTerminals;
}

function validateUrl(value: string): string | undefined {
    const url = value.trim();
    if (!url) {
        return 'Enter the repository URL';
    }
    if (/\s/.test(url)) {
        return 'A repository URL has no spaces';
    }
    return undefined;
}

/**
 * «Clone Repository…» (lazy chunk): URL → parent folder → `git clone --progress` in the backend with
 * a progress notification (cancellable) → the clone opens as a project tab.
 */
export async function runCloneFlow(services: CloneFlowServices): Promise<void> {
    const quickInput = services.container.get<QuickInputService>(QuickInputService);
    const fileDialog = services.container.get<FileDialogService>(FileDialogService);
    const messages = services.container.get(MessageService);

    const input = await quickInput.input({
        title: 'Clone Repository',
        prompt: 'Repository URL (https, ssh or a local path). Enter to choose the parent folder',
        placeHolder: 'https://github.com/org/repo.git',
        validateInput: async value => validateUrl(value)
    });
    const url = input?.trim();
    if (!url || validateUrl(url)) {
        return;
    }
    const parent = await fileDialog.showOpenDialog({
        title: 'Clone Into',
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Clone Here'
    });
    if (!parent) {
        return;
    }
    // Resolved on first use: the backend connection for clones is not created at startup.
    const server = services.container.get<CloneServer>(CloneServer);
    const destination = await server.suggestDestination(url, parent.path.fsPath());
    const name = destination.split('/').pop() || url;

    services.terminals.cloneStarted();
    try {
        const cloneId = await server.clone({ url, destination });
        let cancelled = false;
        const progress = await messages.showProgress(
            { text: `Cloning ${name}`, options: { cancelable: true } },
            () => {
                cancelled = true;
                server.cancel(cloneId);
            }
        );
        const listener = services.cloneClient.onProgressEvent(update => {
            if (update.cloneId === cloneId) {
                progress.report({
                    message: update.message,
                    work: update.percent !== undefined ? { done: update.percent, total: 100 } : undefined
                });
            }
        });
        const result = await services.cloneClient.result(cloneId);
        listener.dispose();
        progress.cancel();
        if (result.error) {
            if (cancelled) {
                messages.info(`Clone of ${name} cancelled.`);
            } else {
                messages.error(`Could not clone ${url}:\n${result.error}`);
            }
            return;
        }
        const id = await services.projects.open(result.destination, { startedAt: epochNow() });
        if (!id) {
            messages.warn(`Cloned into ${result.destination}, but could not open it as a project.`);
        }
    } catch (error) {
        messages.error(`Could not clone ${url}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        services.terminals.cloneFinished();
    }
}
