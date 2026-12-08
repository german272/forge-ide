import { ContainerModule, injectable, inject } from '@theia/core/shared/inversify';
import { ForgeLocalHistorySnapshotter } from '@forge/core';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { FORGE_GIT_PATH, GitClient } from '../common/git-protocol.js';
import { GitService } from './core/git-service.js';
import { GitServerImpl } from './git-server-impl.js';

/** Disposes the shared GitService on backend stop (watchers, askpass socket, pending changelist writes). */
@injectable()
export class GitServiceLifecycle implements BackendApplicationContribution {

    @inject(GitService) protected readonly service!: GitService;

    onStop(): void {
        this.service.dispose();
    }
}

export default new ContainerModule(bind => {
    // One GitService per backend (shared by every project frontend), created on first use.
    // Local History (packages/local-history) snapshots changed files before operations, when it is installed.
    bind(GitService).toDynamicValue(ctx => {
        const snapshotter = ctx.container.isBound(ForgeLocalHistorySnapshotter)
            ? ctx.container.get<ForgeLocalHistorySnapshotter>(ForgeLocalHistorySnapshotter)
            : undefined;
        return new GitService(snapshotter ? { beforeOperation: (files, label) => snapshotter.snapshot(files, label) } : {});
    }).inSingletonScope();
    bind(GitServiceLifecycle).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(GitServiceLifecycle);
    // One GitServerImpl per connection: its own client, askpass prompts and opened projects.
    bind(ConnectionHandler).toDynamicValue(ctx => new RpcConnectionHandler<GitClient>(FORGE_GIT_PATH, client => {
        const server = new GitServerImpl(ctx.container.get(GitService));
        server.setClient(client);
        client.onDidCloseConnection(() => server.dispose());
        return server;
    })).inSingletonScope();
});
