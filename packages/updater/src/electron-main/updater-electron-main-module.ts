import { ContainerModule } from '@theia/core/shared/inversify';
import { RpcConnectionHandler } from '@theia/core/lib/common/messaging/proxy-factory';
import { ElectronMainApplicationContribution } from '@theia/core/lib/electron-main/electron-main-application';
import { ElectronConnectionHandler } from '@theia/core/lib/electron-main/messaging/electron-connection-handler';
import { UPDATE_SERVICE_PATH, UpdateClient } from '../common/update-protocol.js';
import { ForgeUpdaterMain } from './forge-updater-main.js';
import { UpdateConnection } from './update-connection.js';

/** @forge/updater (stage 7): the updater lives in Electron main; views connect over Electron IPC. */
export default new ContainerModule(bind => {
    bind(ForgeUpdaterMain).toSelf().inSingletonScope();
    bind(ElectronMainApplicationContribution).toService(ForgeUpdaterMain);
    bind(ElectronConnectionHandler).toDynamicValue(context => {
        const updater = context.container.get(ForgeUpdaterMain);
        return new RpcConnectionHandler<UpdateClient>(UPDATE_SERVICE_PATH, client => new UpdateConnection(updater, client));
    }).inSingletonScope();
});
