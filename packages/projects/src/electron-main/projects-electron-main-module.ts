import { ContainerModule } from '@theia/core/shared/inversify';
import { app } from '@theia/core/electron-shared/electron';
import { RpcConnectionHandler } from '@theia/core/lib/common/messaging/proxy-factory';
import { ElectronMainWindowService } from '@theia/core/lib/electron-common/electron-main-window-service';
import { TheiaMainApi } from '@theia/core/lib/electron-main/electron-api-main';
import { ElectronMainApplication } from '@theia/core/lib/electron-main/electron-main-application';
import { ElectronConnectionHandler } from '@theia/core/lib/electron-main/messaging/electron-connection-handler';
import { FORGE_PROJECTS_PATH, ProjectsClient } from '../common/projects-protocol.js';
import { ForgeMainApi } from './forge-main-api.js';
import { ForgeMainWindowService } from './forge-main-window-service.js';
import { ForgeProjectsMainApplication } from './forge-projects-main-application.js';
import { ProjectManager } from './project-manager.js';
import { ProjectWindowManager } from './project-window-manager.js';
import { ProjectsConnection } from './projects-connection.js';

// All project views share one renderer process: ~73 MB per warm project instead of ~226 MB
// (docs/stage4-design.md). Must be set before `app.ready`; extension modules load before that.
app.commandLine.appendSwitch('process-per-site');
// The shared renderer is never in background mode, so V8 keeps garbage of other views: the active view
// collects with `gc()` after switches and hibernations (common/memory-reclaim.ts).
app.commandLine.appendSwitch('js-flags', '--expose-gc');

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(ProjectWindowManager).toSelf().inSingletonScope();
    bind(ProjectManager).toSelf().inSingletonScope();

    bind(ForgeProjectsMainApplication).toSelf().inSingletonScope();
    rebind(ElectronMainApplication).toService(ForgeProjectsMainApplication);

    bind(ForgeMainApi).toSelf().inSingletonScope();
    rebind(TheiaMainApi).toService(ForgeMainApi);

    bind(ForgeMainWindowService).toSelf().inSingletonScope();
    rebind(ElectronMainWindowService).toService(ForgeMainWindowService);

    bind(ElectronConnectionHandler).toDynamicValue(context => {
        const manager = context.container.get(ProjectManager);
        return new RpcConnectionHandler<ProjectsClient>(FORGE_PROJECTS_PATH, client => new ProjectsConnection(manager, client));
    }).inSingletonScope();
});
