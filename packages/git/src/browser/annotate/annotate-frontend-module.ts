import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { GitToolWindowTab } from '../branches/branches-api.js';
import { AnnotateContainer, FileHistoryState } from './annotate-api.js';
import { AnnotateContribution, FileHistoryTab } from './annotate-contribution.js';

/**
 * Stage 6 «annotate»: Annotate (git blame in the line number gutter, ForgeGitCommands.TOGGLE_ANNOTATE) and
 * File History (the «History» tab of the Git tool window, ForgeGitCommands.SHOW_FILE_HISTORY). At startup
 * only the commands, menus and the tab registration exist; the gutter and the view are lazy chunks (ui/).
 */
export default new ContainerModule(bind => {
    bind(AnnotateContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(FileHistoryState).toSelf().inSingletonScope();
    bind(AnnotateContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(AnnotateContribution);
    bind(MenuContribution).toService(AnnotateContribution);
    bind(FileHistoryTab).toSelf().inSingletonScope();
    bind(GitToolWindowTab).toService(FileHistoryTab);
});
