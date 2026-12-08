import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { HostedPluginSupport } from '@theia/plugin-ext/lib/hosted/browser/hosted-plugin';
import { PLUGIN_ENABLEMENT_PATH, PluginEnablementServer } from '../../common/enablement-protocol.js';
import { PLUGIN_PROFILER_PATH, PluginProfilerServer } from '../../common/profiler-protocol.js';
import { PLUGIN_TOOL_PATHS_PATH, PluginToolPathsServer } from '../../common/runtime/plugin-tool-defaults.js';
import { PluginProfilerClient, PluginProjectEnablement } from '../plugins-api.js';
import { ForgeHostedPluginSupport } from './forge-hosted-plugin-support.js';
import { PluginToolDefaults, PluginToolPathsServerProvider } from './plugin-tool-defaults.js';
import { PluginsRuntimeContribution } from './plugins-runtime-contribution.js';
import { ForgePluginProfilerClient } from './profiler-client.js';
import { ForgePluginProjectEnablement } from './project-enablement.js';
import {
    HostedPluginSupportProvider, PluginEnablementServerProvider, PluginProfilerServerProvider, PluginsRuntimeContainer
} from './runtime-services.js';

/**
 * @forge/plugins — runtime part (stage 7): per-project enablement (rebound HostedPluginSupport) and the Plugin
 * Profiler client. Eager part: DI bindings, commands and a test hook; the profiler view is a lazy chunk.
 */
export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(PluginsRuntimeContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();

    let enablementServer: PluginEnablementServer | undefined;
    bind(PluginEnablementServerProvider).toFactory(ctx => () => enablementServer ??=
        ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider).createProxy<PluginEnablementServer>(PLUGIN_ENABLEMENT_PATH));
    let profilerServer: PluginProfilerServer | undefined;
    bind(PluginProfilerServerProvider).toFactory(ctx => () => profilerServer ??=
        ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider).createProxy<PluginProfilerServer>(PLUGIN_PROFILER_PATH));
    let toolPathsServer: PluginToolPathsServer | undefined;
    bind(PluginToolPathsServerProvider).toFactory(ctx => () => toolPathsServer ??=
        ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider).createProxy<PluginToolPathsServer>(PLUGIN_TOOL_PATHS_PATH));
    bind(PluginToolDefaults).toSelf().inSingletonScope();
    bind(HostedPluginSupportProvider).toFactory(ctx => () => ctx.container.get(HostedPluginSupport));

    bind(ForgePluginProjectEnablement).toSelf().inSingletonScope();
    bind(PluginProjectEnablement).toService(ForgePluginProjectEnablement);
    bind(ForgePluginProfilerClient).toSelf().inSingletonScope();
    bind(PluginProfilerClient).toService(ForgePluginProfilerClient);

    bind(ForgeHostedPluginSupport).toSelf().inSingletonScope();
    rebind(HostedPluginSupport).toService(ForgeHostedPluginSupport);

    bind(PluginsRuntimeContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(PluginsRuntimeContribution);
    bind(FrontendApplicationContribution).toService(PluginsRuntimeContribution);
});
