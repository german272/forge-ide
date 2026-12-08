import { ContainerModule, inject, injectable } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { ConnectionContainerModule } from '@theia/core/lib/node/messaging/connection-container-module';
import { PluginHostEnvironmentVariable } from '@theia/plugin-ext/lib/common/plugin-protocol';
import { PLUGIN_ENABLEMENT_PATH, PluginEnablementServer, ProjectPluginSettings } from '../../common/enablement-protocol.js';
import { PLUGIN_PROFILER_PATH, PluginProfilerServer } from '../../common/profiler-protocol.js';
import { PluginEnablementStore } from './enablement-store.js';
import { PluginProfilerConnection, PluginProfilerEnvContribution } from './profiler-env-contribution.js';
import { PluginProfilerHub } from './profiler-hub.js';
import { PluginProfilerServerImpl } from './plugin-profiler-server-impl.js';
import { PLUGIN_TOOL_PATHS_PATH } from '../../common/runtime/plugin-tool-defaults.js';
import { PluginToolPathsServerImpl } from './plugin-tool-paths-server.js';

@injectable()
export class PluginEnablementServerImpl implements PluginEnablementServer {

    @inject(PluginEnablementStore) protected readonly store!: PluginEnablementStore;

    getProjectSettings(projectId: string): Promise<ProjectPluginSettings> {
        return this.store.read(projectId);
    }

    setDisabledForProject(projectId: string, pluginId: string, disabled: boolean): Promise<ProjectPluginSettings> {
        return this.store.setDisabled(projectId, pluginId, disabled);
    }
}

/**
 * Per frontend connection = per project view: the profiler token, the env of its plugin host and its profiler
 * service. Theia's HostedPluginProcess lives in the same connection container and collects
 * PluginHostEnvironmentVariable contributions from it.
 */
const profilerConnectionModule = ConnectionContainerModule.create(({ bind, bindBackendService }) => {
    bind(PluginProfilerConnection).toSelf().inSingletonScope();
    bind(PluginProfilerEnvContribution).toSelf().inSingletonScope();
    bind(PluginHostEnvironmentVariable).toService(PluginProfilerEnvContribution);
    bind(PluginProfilerServerImpl).toSelf().inSingletonScope();
    bindBackendService<PluginProfilerServer>(PLUGIN_PROFILER_PATH, PluginProfilerServerImpl);
});

/** @forge/plugins — runtime part, backend (stage 7): per-project enablement store, Plugin Profiler, tool paths for plugins. */
export default new ContainerModule(bind => {
    bind(PluginEnablementStore).toDynamicValue(() => new PluginEnablementStore()).inSingletonScope();
    bind(PluginEnablementServerImpl).toSelf().inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(PLUGIN_ENABLEMENT_PATH, () => ctx.container.get(PluginEnablementServerImpl))
    ).inSingletonScope();

    bind(PluginToolPathsServerImpl).toSelf().inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(PLUGIN_TOOL_PATHS_PATH, () => ctx.container.get(PluginToolPathsServerImpl))
    ).inSingletonScope();

    bind(PluginProfilerHub).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(PluginProfilerHub);
    bind(ConnectionContainerModule).toConstantValue(profilerConnectionModule);
});
