import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { FIRST_RUN_SERVICE_PATH, FirstRunServer } from '../common/first-run-protocol.js';
import { FirstRunContribution, FirstRunServerProvider } from './first-run-contribution.js';

/** @forge/first-run frontend (stage 7): «Welcome to Forge IDE» on the first launch, `forge.firstRun.show`. */
export default new ContainerModule(bind => {
    let server: FirstRunServer | undefined;
    // The proxy (an RPC channel) is created on first use, after the layout is ready.
    bind(FirstRunServerProvider).toFactory(ctx => () =>
        server ??= ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider).createProxy<FirstRunServer>(FIRST_RUN_SERVICE_PATH));
    bind(FirstRunContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(FirstRunContribution);
    bind(CommandContribution).toService(FirstRunContribution);
});
