import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { ResourceResolver } from '@theia/core/lib/common/resource';
import { LOCAL_HISTORY_PATH, LocalHistoryServer } from '../common/local-history-protocol.js';
import { LocalHistoryResourceResolver } from './history-resource.js';
import { LocalHistoryContainer, LocalHistoryEvents, LocalHistoryServerProvider } from './local-history-api.js';
import { LocalHistoryContribution } from './local-history-contribution.js';
import { LocalHistorySaveTracker } from './save-tracker.js';

/**
 * Local History frontend (stage 6): snapshot requests on save, Show History, Put Label. At startup only
 * the commands, menus, the save listeners and the `forge-local-history:` resolver exist; the RPC proxy is
 * created on the first snapshot and the history view is a lazy chunk.
 */
export default new ContainerModule(bind => {
    bind(LocalHistoryServer).toDynamicValue(ctx => {
        const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        return provider.createProxy<LocalHistoryServer>(LOCAL_HISTORY_PATH);
    }).inSingletonScope();
    bind(LocalHistoryServerProvider).toFactory(ctx => () => ctx.container.get<LocalHistoryServer>(LocalHistoryServer));
    bind(LocalHistoryContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();

    bind(LocalHistoryResourceResolver).toSelf().inSingletonScope();
    bind(ResourceResolver).toService(LocalHistoryResourceResolver);

    bind(LocalHistorySaveTracker).toSelf().inSingletonScope();
    bind(LocalHistoryEvents).toService(LocalHistorySaveTracker);
    bind(FrontendApplicationContribution).toService(LocalHistorySaveTracker);

    bind(LocalHistoryContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(LocalHistoryContribution);
    bind(MenuContribution).toService(LocalHistoryContribution);
});
