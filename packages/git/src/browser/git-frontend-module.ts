import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { KeybindingContribution } from '@theia/core/lib/browser/keybinding';
import { RemoteConnectionProvider, ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { GitStatusSource } from '@forge/tree/lib/browser/git-status-source';
import { ToolWindowContribution } from '@forge/layout/lib/browser/tool-window-registry';
import { bindGitPreferences } from '../common/git-preferences.js';
import { FORGE_GIT_PATH, GitServer } from '../common/git-protocol.js';
import { ChangelistService } from './commit/changelist-service.js';
import { CommitContribution } from './commit/commit-contribution.js';
import { ScmContribution } from '@theia/scm/lib/browser/scm-contribution';
import { ForgeStockScmContribution } from './commit/stock-scm-override.js';
import { CommitSelectionImpl } from './commit/commit-selection.js';
import { CommitContainer } from './commit/commit-view-api.js';
import { GitClientEventsImpl, GitClientImpl } from './core/git-client.js';
import { GitCoreContribution } from './core/git-core-contribution.js';
import { GitRepositoriesImpl, GitServerProvider } from './core/git-repositories.js';
import { GitTreeStatusSource } from './core/git-tree-status-source.js';
import { TreeRollbackContribution } from './core/tree-rollback-contribution.js';
import { CommitSelection, GitClientEvents, GitRepositories } from './git-frontend-api.js';

/**
 * Git core of the frontend (stage 5): the GitServer proxy and client, the status model (GitRepositories),
 * tree colours from GitService, CommitSelection and the Commit tool window (its widget is a lazy chunk).
 * Startup cost: a few small classes; the project is opened in GitService after the first frame.
 */
export default new ContainerModule((bind, _unbind, isBound, rebind) => {
    bindGitPreferences(bind);

    // RPC: the proxy (and its connection) is created on first use, after the layout is up.
    bind(GitClientImpl).toSelf().inSingletonScope();
    bind(GitClientEventsImpl).toSelf().inSingletonScope();
    bind(GitClientEvents).toService(GitClientEventsImpl);
    bind(GitServer).toDynamicValue(ctx => {
        const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
        return provider.createProxy<GitServer>(FORGE_GIT_PATH, ctx.container.get(GitClientImpl));
    }).inSingletonScope();
    bind(GitServerProvider).toFactory(ctx => () => ctx.container.get<GitServer>(GitServer));

    bind(GitRepositoriesImpl).toSelf().inSingletonScope();
    bind(GitRepositories).toService(GitRepositoriesImpl);
    bind(GitCoreContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(GitCoreContribution);
    bind(TreeRollbackContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(TreeRollbackContribution);
    bind(MenuContribution).toService(TreeRollbackContribution);

    // Tree colours now come from GitService (the tree's own `git status` runner stays bound but unused).
    bind(GitTreeStatusSource).toSelf().inSingletonScope();
    if (isBound(GitStatusSource)) {
        rebind(GitStatusSource).toService(GitTreeStatusSource);
    } else {
        bind(GitStatusSource).toService(GitTreeStatusSource);
    }

    // Commit: changelists and the selection are small and created on demand; the window is a lazy chunk.
    bind(ChangelistService).toSelf().inSingletonScope();
    bind(CommitSelectionImpl).toSelf().inSingletonScope();
    bind(CommitSelection).toService(CommitSelectionImpl);
    bind(CommitContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    rebind(ScmContribution).to(ForgeStockScmContribution).inSingletonScope();
    bind(CommitContribution).toSelf().inSingletonScope();
    for (const identifier of [ToolWindowContribution, CommandContribution, KeybindingContribution, WidgetFactory]) {
        bind(identifier).toService(CommitContribution);
    }
});
