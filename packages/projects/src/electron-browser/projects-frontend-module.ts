import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { OpenHandler } from '@theia/core/lib/browser/opener-service';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { ElectronIpcConnectionProvider } from '@theia/core/lib/electron-browser/messaging/electron-ipc-connection-source';
import { WorkspaceOpenHandlerContribution } from '@theia/workspace/lib/browser/workspace-service';
import { ProjectTabsProvider } from '@forge/layout/lib/browser/project-tabs-provider';
import { CloneServer, FORGE_CLONE_PATH } from '../common/clone-protocol.js';
import { FORGE_PROJECTS_PATH, ProjectsServer } from '../common/projects-protocol.js';
import { CloneClientImpl } from './clone-client.js';
import { ProjectCommandContribution, ProjectsContainer } from './project-commands.js';
import { ProjectLifecycle } from './project-lifecycle.js';
import { ProjectMemoryReclaimer } from './project-memory.js';
import { ProjectOpenHandler, ProjectWorkspaceOpenHandler } from './project-open-handlers.js';
import { projectIdFromSearch } from './project-paths.js';
import { ProjectPerf } from './project-perf.js';
import { bindProjectsPreferences } from './project-preferences.js';
import { ProjectId, ProjectService } from './project-service.js';
import { ProjectStorageService } from './project-storage-service.js';
import { ForgeProjectTabsProvider } from './project-tabs-provider.js';
import { ProjectTerminalBridge } from './project-terminal-bridge.js';
import { ProjectTerminals } from './project-terminal.js';
import { ProjectsClientImpl } from './projects-client.js';

/**
 * Loaded in every project view (one Theia frontend per project, docs/stage4-design.md). A window
 * without `?forgeProject=` (a standalone Theia window) keeps layout's single-workspace tab.
 */
export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bindProjectsPreferences(bind);

    const projectId = projectIdFromSearch(window.location.search);
    if (!projectId) {
        return;
    }
    bind(ProjectId).toConstantValue(projectId);
    bind(ProjectsContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();

    // Main (ProjectManager) over Electron IPC.
    bind(ProjectsClientImpl).toSelf().inSingletonScope();
    bind(ProjectsServer).toDynamicValue(ctx =>
        ElectronIpcConnectionProvider.createProxy<ProjectsServer>(ctx.container, FORGE_PROJECTS_PATH, ctx.container.get(ProjectsClientImpl))
    ).inSingletonScope();
    bind(ProjectService).toSelf().inSingletonScope();
    bind(ProjectTerminals).toSelf().inSingletonScope();

    // Title bar tabs and the project's own storage.
    bind(ForgeProjectTabsProvider).toSelf().inSingletonScope();
    rebind(ProjectTabsProvider).toService(ForgeProjectTabsProvider);
    bind(ProjectStorageService).toSelf().inSingletonScope();
    rebind(StorageService).toService(ProjectStorageService);

    bind(ProjectCommandContribution).toSelf().inSingletonScope();
    for (const identifier of [CommandContribution, MenuContribution, FrontendApplicationContribution]) {
        bind(identifier).toService(ProjectCommandContribution);
    }
    bind(ProjectLifecycle).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ProjectLifecycle);
    bind(ProjectTerminalBridge).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ProjectTerminalBridge);
    bind(ProjectPerf).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ProjectPerf);
    bind(ProjectMemoryReclaimer).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ProjectMemoryReclaimer);

    // Opening folders and other projects' files.
    bind(ProjectWorkspaceOpenHandler).toSelf().inSingletonScope();
    bind(WorkspaceOpenHandlerContribution).toService(ProjectWorkspaceOpenHandler);
    bind(ProjectOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(ProjectOpenHandler);

    // «Clone repository»: the backend proxy is created on first use only.
    bind(CloneClientImpl).toSelf().inSingletonScope();
    bind(CloneServer).toDynamicValue(ctx => {
        const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        return provider.createProxy<CloneServer>(FORGE_CLONE_PATH, ctx.container.get(CloneClientImpl));
    }).inSingletonScope();
});
