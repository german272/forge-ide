import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { bindTerminalPreferences } from '../common/terminal-preferences.js';
import { FORGE_TERMINAL_SERVICE_PATH, ForgeTerminalClient } from '../common/terminal-protocol.js';
import { ForgeTerminalBackend, ForgeTerminalConnection } from './forge-terminal-server.js';

/**
 * Backend of Forge terminals: one shared ForgeTerminalBackend (shells, warm pool, scripts) and a
 * ForgeTerminalServer per frontend connection that receives the shell events.
 */
export default new ContainerModule(bind => {
    bindTerminalPreferences(bind);
    bind(ForgeTerminalBackend).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(ForgeTerminalBackend);
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler<ForgeTerminalClient>(FORGE_TERMINAL_SERVICE_PATH, client => {
            const connection = new ForgeTerminalConnection(ctx.container.get(ForgeTerminalBackend));
            connection.setClient(client);
            client.onDidCloseConnection(() => connection.dispose());
            return connection;
        })
    ).inSingletonScope();
});
