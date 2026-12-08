import { QuickInputService, QuickPickItem } from '@theia/core/lib/common/quick-pick-service';
import { CommandService } from '@theia/core/lib/common/command';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import URI from '@theia/core/lib/common/uri';

/**
 * Stage 1 stand-in for the Recent Projects popup behind [+]: "Open Folder…" and the recent
 * workspaces. Loaded with a dynamic import on the first click, never at startup. Stage 4 replaces
 * it with the real popup (search, clone, several open projects).
 */
export interface RecentProjectsServices {
    readonly quickInput: QuickInputService;
    readonly workspaceService: WorkspaceService;
    readonly commands: CommandService;
}

interface RecentProjectItem extends QuickPickItem {
    readonly run: () => unknown;
}

export const OPEN_FOLDER_COMMAND = 'workspace:openFolder';

export async function showRecentProjects(services: RecentProjectsServices): Promise<void> {
    const current = services.workspaceService.workspace?.resource.toString();
    const recent = (await services.workspaceService.recentWorkspaces()).filter(uri => uri !== current);
    const items: RecentProjectItem[] = [
        { label: 'Open Folder…', run: () => services.commands.executeCommand(OPEN_FOLDER_COMMAND) },
        ...recent.map(uri => {
            const location = new URI(uri);
            return {
                label: location.path.base,
                description: location.path.fsPath(),
                run: () => services.workspaceService.open(location)
            };
        })
    ];
    const picked = await services.quickInput.pick(items, { placeHolder: 'Open a project' });
    if (picked) {
        await picked.run();
    }
}
