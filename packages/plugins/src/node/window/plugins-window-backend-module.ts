import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { PluginDeployer } from '@theia/plugin-ext';
import { PLUGINS_WINDOW_PATH } from '../../common/window/plugins-window-protocol.js';
import { PluginsWindowServerImpl } from './plugins-window-server.js';
import { ForgePluginDeployer } from './forge-plugin-deployer.js';
import { VsixReinstallResolver } from './vsix-reinstall-resolver.js';

/**
 * @forge/plugins — window part, backend (stage 7): `.vsix` manifests for the Plugins window, and reinstall of an
 * identical `.vsix` version (replaces it, as VS Code does). See docs/stage7-design.md.
 */
export default new ContainerModule((bind, unbind, isBound, rebind) => {
    bind(PluginsWindowServerImpl).toSelf().inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(PLUGINS_WINDOW_PATH, () => ctx.container.get(PluginsWindowServerImpl))
    ).inSingletonScope();

    bind(VsixReinstallResolver).toSelf().inSingletonScope();
    bind(ForgePluginDeployer).toSelf().inSingletonScope();
    rebind(PluginDeployer).toService(ForgePluginDeployer);
});
