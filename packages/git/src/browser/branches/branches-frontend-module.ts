import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { WidgetFactory } from '@theia/core/lib/browser/widget-manager';
import { CommandContribution } from '@theia/core/lib/common/command';
import { bindContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { TitleBarBranchProvider } from '@forge/layout/lib/browser/title-bar-branch';
import { ToolWindowContribution } from '@forge/layout/lib/browser/tool-window-registry';
import { BranchIndicatorService } from './branch-indicator.js';
import { BranchesContainer, GitToolWindowTab } from './branches-api.js';
import { AskpassController, BranchesCommandContribution } from './branches-contribution.js';
import { BranchesUiLoader } from './branches-ui-loader.js';
import { GitConsoleTab, GitToolWindowContribution } from './git-tool-window-contribution.js';

/**
 * Stage 5 «branches»: branch button in the title bar and the status bar, branches popup, Push dialog,
 * Pull / Update Project, Fetch, askpass dialog, Git tool window with its Console tab.
 * At startup only the indicator, the commands, the askpass listener and the tool window registration
 * exist; the popup, the dialogs and the tool window widget load on first use.
 */
export default new ContainerModule(bind => {
    bind(BranchesContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(BranchesUiLoader).toSelf().inSingletonScope();

    bind(BranchIndicatorService).toSelf().inSingletonScope();
    bind(TitleBarBranchProvider).toService(BranchIndicatorService);
    bind(FrontendApplicationContribution).toService(BranchIndicatorService);

    bind(BranchesCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(BranchesCommandContribution);

    bind(AskpassController).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AskpassController);

    bindContributionProvider(bind, GitToolWindowTab);
    bind(GitConsoleTab).toSelf().inSingletonScope();
    bind(GitToolWindowTab).toService(GitConsoleTab);
    bind(GitToolWindowContribution).toSelf().inSingletonScope();
    bind(ToolWindowContribution).toService(GitToolWindowContribution);
    bind(WidgetFactory).toService(GitToolWindowContribution);
});
