import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { bindSearchPreferences } from '../common/search-preferences.js';
import { FORGE_SEARCH_PATH, ForgeSearchClient } from '../common/search-protocol.js';
import { ForgeSearchServerImpl } from './forge-search-server.js';

export default new ContainerModule(bind => {
    bindSearchPreferences(bind);
    // One server per connection; it gets its own RipgrepSearchInWorkspaceServer (bound transient by Theia).
    bind(ForgeSearchServerImpl).toSelf();
    bind(ConnectionHandler).toDynamicValue(ctx => new RpcConnectionHandler<ForgeSearchClient>(FORGE_SEARCH_PATH, client => {
        const server = ctx.container.get(ForgeSearchServerImpl);
        server.setClient(client);
        client.onDidCloseConnection(() => server.dispose());
        return server;
    })).inSingletonScope();
});
