import '../../src/browser/style/tree.css';
import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ServiceConnectionProvider } from '@theia/core/lib/browser/messaging/service-connection-provider';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { FileNavigatorContribution } from '@theia/navigator/lib/browser/navigator-contribution';
import { ToolWindowContribution } from '@forge/layout/lib/browser/tool-window-registry';
import { FORGE_TREE_SERVICE_PATH, ForgeTreeServer } from '../common/tree-protocol.js';
import { ForgeFileNavigatorContribution } from './forge-file-navigator-contribution.js';
import { BackendGitStatusSource, GitStatusSource } from './git-status-source.js';
import { ProjectTreeContribution } from './project-tree-contribution.js';
import { PROJECT_TREE_WIDGET_ID, ProjectTreeWidget } from './project-tree-widget.js';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(ForgeTreeServer).toDynamicValue(ctx =>
        ServiceConnectionProvider.createProxy<ForgeTreeServer>(ctx.container, FORGE_TREE_SERVICE_PATH)
    ).inSingletonScope();

    // Stage 5 replaces the git colours source: rebind(GitStatusSource).to(...).
    bind(BackendGitStatusSource).toSelf().inSingletonScope();
    bind(GitStatusSource).toService(BackendGitStatusSource);

    bind(ProjectTreeWidget).toSelf();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: PROJECT_TREE_WIDGET_ID,
        createWidget: () => ctx.container.get(ProjectTreeWidget)
    })).inSingletonScope();

    bind(ProjectTreeContribution).toSelf().inSingletonScope();
    for (const identifier of [ToolWindowContribution, CommandContribution, MenuContribution, TabBarToolbarContribution, FrontendApplicationContribution]) {
        bind(identifier).toService(ProjectTreeContribution);
    }

    // The stock Explorer: same contribution points, but it never shows its view (see the class).
    // @theia/navigator is a dependency of this package, so its module is loaded before this one.
    bind(ForgeFileNavigatorContribution).toSelf().inSingletonScope();
    rebind(FileNavigatorContribution).toService(ForgeFileNavigatorContribution);
});
