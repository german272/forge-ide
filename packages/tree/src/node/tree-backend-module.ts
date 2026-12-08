import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { FORGE_TREE_SERVICE_PATH, ForgeTreeServer } from '../common/tree-protocol.js';
import { ForgeTreeServerImpl } from './forge-tree-server.js';

export default new ContainerModule(bind => {
    bind(ForgeTreeServerImpl).toSelf().inSingletonScope();
    bind(ForgeTreeServer).toService(ForgeTreeServerImpl);
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(FORGE_TREE_SERVICE_PATH, () => ctx.container.get<ForgeTreeServer>(ForgeTreeServer))
    ).inSingletonScope();
});
