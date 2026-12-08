import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ElectronMainMenuFactory } from '@theia/core/lib/electron-browser/menu/electron-main-menu-factory';
import { ElectronIpcConnectionProvider } from '@theia/core/lib/electron-browser/messaging/electron-ipc-connection-source';
import { UPDATE_SERVICE_PATH, UpdateServer } from '../common/update-protocol.js';
import { UpdateClientImpl } from './update-client.js';
import { bindUpdatePreferences } from './update-preferences.js';
import { UpdaterFrontendContribution, UpdateServerProvider } from './updater-frontend-contribution.js';
import { ForgeUpdaterMenuFactory } from './updater-menu-factory.js';

/** @forge/updater (stage 7): «Check for Updates…», status bar item and notifications. See docs/stage7-design.md. */
export default new ContainerModule((bind, _unbind, isBound, rebind) => {
    bindUpdatePreferences(bind);
    bind(UpdateClientImpl).toSelf().inSingletonScope();
    bind(UpdateServerProvider).toDynamicValue(context => {
        let server: UpdateServer | undefined;
        const provider: UpdateServerProvider = () => {
            server ??= ElectronIpcConnectionProvider.createProxy<UpdateServer>(context.container, UPDATE_SERVICE_PATH, context.container.get(UpdateClientImpl));
            return server;
        };
        return provider;
    }).inSingletonScope();
    bind(UpdaterFrontendContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(UpdaterFrontendContribution);
    bind(MenuContribution).toService(UpdaterFrontendContribution);
    bind(FrontendApplicationContribution).toService(UpdaterFrontendContribution);

    if (isBound(ElectronMainMenuFactory)) {
        bind(ForgeUpdaterMenuFactory).toSelf().inSingletonScope();
        rebind(ElectronMainMenuFactory).toService(ForgeUpdaterMenuFactory);
    }
});
