import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { SearchInWorkspaceFrontendContribution } from '@theia/search-in-workspace/lib/browser/search-in-workspace-frontend-contribution';
import { bindSearchPreferences } from '../common/search-preferences.js';
import { FORGE_SEARCH_PATH, ForgeSearchServer } from '../common/search-protocol.js';
import { ForgeSearchClientImpl } from './forge-search-client.js';
import { RecentFilesTracker } from './recent-files-tracker.js';
import { SearchContainer, SearchContribution } from './search-contribution.js';
import { ForgeStockSearchContribution } from './stock-search-override.js';

export default new ContainerModule((bind, _unbind, isBound, rebind) => {
    bindSearchPreferences(bind);

    // Backend proxy: resolved on the first search only.
    bind(ForgeSearchClientImpl).toSelf().inSingletonScope();
    bind(ForgeSearchServer).toDynamicValue(ctx => {
        const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        return provider.createProxy<ForgeSearchServer>(FORGE_SEARCH_PATH, ctx.container.get(ForgeSearchClientImpl));
    }).inSingletonScope();

    bind(SearchContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(SearchContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(SearchContribution);

    bind(RecentFilesTracker).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(RecentFilesTracker);

    // Theia's Search view gives way to the popup and the Find window.
    if (isBound(SearchInWorkspaceFrontendContribution)) {
        rebind(SearchInWorkspaceFrontendContribution).to(ForgeStockSearchContribution).inSingletonScope();
    }
});
