import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { TerminalFrontendContribution } from '@theia/terminal/lib/browser/terminal-frontend-contribution';
import { TerminalCreationHandler } from '@theia/terminal/lib/browser/terminal-creation-handler';
import { FORGE_TERMINAL_SERVICE_PATH, ForgeTerminalServer } from '../../common/terminal-protocol.js';
import type { TerminalBindings } from '../terminal-frontend-module.js';
import { ForgeTerminalPanelController, ForgeTerminalService } from '../terminal-service-api.js';
import { ForgeTerminalServiceImpl } from './forge-terminal-service.js';
import { ForgeTerminalClientImpl, ForgeTerminalPanelControllerProvider, ForgeTerminalServerProvider } from './terminal-client.js';
import { TerminalServiceContribution } from './terminal-commands-contribution.js';
import { ForgeTerminalCreationHandler, ForgeTheiaTerminalContribution } from './theia-terminal-adapter.js';

/** Bindings of the 'service' piece: the ForgeTerminalService, its RPC client, commands and the Theia terminal adapters. */
export const bindTerminalService: TerminalBindings = (bind, _unbind, isBound, rebind) => {
    bind(ForgeTerminalClientImpl).toSelf().inSingletonScope();
    if (!isBound(ForgeTerminalServer)) {
        bind(ForgeTerminalServer).toDynamicValue(ctx =>
            ServiceConnectionProvider.createProxy<ForgeTerminalServer>(ctx.container, FORGE_TERMINAL_SERVICE_PATH, ctx.container.get(ForgeTerminalClientImpl))
        ).inSingletonScope();
    }
    bind(ForgeTerminalServerProvider).toFactory(ctx => () => ctx.container.get<ForgeTerminalServer>(ForgeTerminalServer));
    bind(ForgeTerminalPanelControllerProvider).toFactory(ctx => () =>
        ctx.container.isBound(ForgeTerminalPanelController) ? ctx.container.get<ForgeTerminalPanelController>(ForgeTerminalPanelController) : undefined
    );

    bind(ForgeTerminalServiceImpl).toSelf().inSingletonScope();
    bind(ForgeTerminalService).toService(ForgeTerminalServiceImpl);

    bind(TerminalServiceContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(TerminalServiceContribution);
    bind(CommandContribution).toService(TerminalServiceContribution);

    // Every terminal lives in the Forge panel: Theia's contribution is replaced (TerminalService and its
    // contribution points are bound `toService(TerminalFrontendContribution)`, so they follow), and
    // terminals opened by plugins / tasks are claimed before Theia docks them into the bottom panel.
    bind(ForgeTheiaTerminalContribution).toSelf().inSingletonScope();
    rebind(TerminalFrontendContribution).toService(ForgeTheiaTerminalContribution);
    bind(ForgeTerminalCreationHandler).toSelf().inSingletonScope();
    bind(TerminalCreationHandler).toService(ForgeTerminalCreationHandler);
};
