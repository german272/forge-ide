import { ContainerModule } from '@theia/core/shared/inversify';
import { AboutDialog } from '@theia/core/lib/browser/about-dialog';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { VSXExtensionsContribution } from '@theia/vsx-registry/lib/browser/vsx-extensions-contribution';
import { PLUGINS_WINDOW_PATH, PluginsWindowServer } from '../../common/window/plugins-window-protocol.js';
import { ForgeAboutDialog } from './forge-about-dialog.js';
import { ForgeVSXExtensionsContribution } from './forge-vsx-extensions-contribution.js';
import { PluginsRecommendationsContribution } from './plugins-recommendations.js';
import { PluginsTestHookContribution } from './plugins-test-hook.js';
import { PluginsWindowContainer, PluginsWindowServerProxy } from './plugins-window-api.js';
import { PluginsWindowContribution } from './plugins-window-contribution.js';
import { PluginsWindowUiLoader } from './plugins-window-ui-loader.js';
import { VsixDropContribution } from './vsix-drop.js';

/**
 * @forge/plugins — window part (stage 7, docs/stage7-design.md «Окно Plugins»): the Plugins window
 * (Marketplace · Installed), `.vsix` install (command and drop), recommendations of `.vscode/extensions.json`,
 * the «Not available in Forge» cards, the VS Code API version in About. At startup only the commands, menus,
 * toolbar item, the drop listener and a delayed recommendations check exist; the window and every plugin
 * operation are a lazy chunk (ui/plugins-window-ui.ts).
 */
export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(PluginsWindowContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(PluginsWindowServerProxy).toDynamicValue(ctx => {
        const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        return provider.createProxy<PluginsWindowServer>(PLUGINS_WINDOW_PATH);
    }).inSingletonScope();
    bind(PluginsWindowUiLoader).toSelf().inSingletonScope();

    bind(PluginsWindowContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(PluginsWindowContribution);
    bind(MenuContribution).toService(PluginsWindowContribution);
    bind(TabBarToolbarContribution).toService(PluginsWindowContribution);
    bind(WidgetFactory).toService(PluginsWindowContribution);

    bind(PluginsRecommendationsContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(PluginsRecommendationsContribution);
    bind(VsixDropContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(VsixDropContribution);
    bind(PluginsTestHookContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(PluginsTestHookContribution);

    rebind(AboutDialog).to(ForgeAboutDialog).inSingletonScope();
    rebind(VSXExtensionsContribution).to(ForgeVSXExtensionsContribution).inSingletonScope();
});
