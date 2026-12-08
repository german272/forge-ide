import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { CloneClient, FORGE_CLONE_PATH } from '../common/clone-protocol.js';
import { CloneServerImpl } from './clone-server.js';

export default new ContainerModule(bind => {
    // «Clone repository»: one server per frontend connection; its clones stop with the connection.
    bind(CloneServerImpl).toSelf();
    bind(ConnectionHandler).toDynamicValue(ctx => new RpcConnectionHandler<CloneClient>(FORGE_CLONE_PATH, client => {
        const server = ctx.container.get(CloneServerImpl);
        server.setClient(client);
        client.onDidCloseConnection(() => server.dispose());
        return server;
    })).inSingletonScope();
});
