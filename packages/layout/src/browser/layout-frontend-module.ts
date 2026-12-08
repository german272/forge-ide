import '../../src/browser/style/layout.css';
import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ApplicationShell, WidgetAreaResolver } from '@theia/core/lib/browser/shell/application-shell';
import { SidePanelHandler } from '@theia/core/lib/browser/shell/side-panel-handler';
import { StatusBarViewModel } from '@theia/core/lib/browser/status-bar/status-bar-view-model';
import { TabBarToolbarContribution } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { BreadcrumbsStatus } from './breadcrumbs-status.js';
import { BuiltinToolWindows } from './builtin-tool-windows.js';
import { ForgeApplicationShell } from './forge-application-shell.js';
import { ForgeSidePanelHandler } from './forge-side-panel-handler.js';
import { ForgeStatusBarViewModel } from './forge-status-bar-view-model.js';
import { ForgeWidgetAreaResolver } from './forge-widget-area-resolver.js';
import { HotkeyLabels } from './hotkey-labels.js';
import { LayoutEvents } from './layout-events.js';
import { LayoutFrontendContribution } from './layout-frontend-contribution.js';
import { ProjectTabsProvider, WorkspaceProjectTabsProvider } from './project-tabs-provider.js';
import { RunConfigurationController } from './run-configuration-controller.js';
import { ForgeTitleBar } from './title-bar-widget.js';
import { ToolWindowManager } from './tool-window-manager.js';
import { ToolWindowPlacements } from './tool-window-placements.js';
import { ToolWindowContribution, ToolWindowRegistry } from './tool-window-registry.js';
import { StripeSide, ToolWindowStripe, ToolWindowStripeFactory } from './tool-window-stripe.js';
import { ToolWindowViewModel } from './tool-window-view-model.js';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    // Shell: WebStorm arrangement, side panels without the activity bar, status bar order.
    bind(LayoutEvents).toSelf().inSingletonScope();
    bind(ForgeApplicationShell).toSelf().inSingletonScope();
    rebind(ApplicationShell).toService(ForgeApplicationShell);
    rebind(SidePanelHandler).to(ForgeSidePanelHandler);
    rebind(StatusBarViewModel).to(ForgeStatusBarViewModel).inSingletonScope();

    // Tool windows.
    bindContributionProvider(bind, ToolWindowContribution);
    bind(ToolWindowRegistry).toSelf().inSingletonScope();
    bind(BuiltinToolWindows).toSelf().inSingletonScope();
    bind(ToolWindowContribution).toService(BuiltinToolWindows);
    bind(ToolWindowPlacements).toSelf().inSingletonScope();
    bind(ForgeWidgetAreaResolver).toSelf().inSingletonScope();
    rebind(WidgetAreaResolver).toService(ForgeWidgetAreaResolver);
    bind(ToolWindowViewModel).toSelf().inSingletonScope();
    bind(ToolWindowManager).toSelf().inSingletonScope();
    bind(HotkeyLabels).toSelf().inSingletonScope();
    bind(ToolWindowStripe).toSelf();
    bind(ToolWindowStripeFactory).toFactory(context => (side: StripeSide) => context.container.get(ToolWindowStripe).configure(side));

    // Title bar and status bar.
    bind(WorkspaceProjectTabsProvider).toSelf().inSingletonScope();
    bind(ProjectTabsProvider).toService(WorkspaceProjectTabsProvider);
    bind(RunConfigurationController).toSelf().inSingletonScope();
    bind(CommandContribution).toService(RunConfigurationController);
    bind(ForgeTitleBar).toSelf().inSingletonScope();
    bind(BreadcrumbsStatus).toSelf().inSingletonScope();

    bind(LayoutFrontendContribution).toSelf().inSingletonScope();
    for (const identifier of [FrontendApplicationContribution, CommandContribution, MenuContribution, TabBarToolbarContribution]) {
        bind(identifier).toService(LayoutFrontendContribution);
    }
});
