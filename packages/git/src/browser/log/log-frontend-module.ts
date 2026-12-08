import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MenuContribution } from '@theia/core/lib/common/menu';
import { GitToolWindowTab } from '../branches/branches-api.js';
import { GitLogSelection } from '../git-frontend-api.js';
import { LogContainer } from './log-api.js';
import { GitLogTab, LogActionsLoader, LogCommandContribution } from './log-contribution.js';
import { GitLogSelectionImpl } from './log-selection.js';

/**
 * Stage 6 «Log» (docs/stage6-design.md): the Log tab of the Git tool window (graph, filters, details),
 * Show Log and the commit actions it owns. At startup only the tab registration, the commands, the
 * context menu entries and the selection holder exist; the view and the actions are lazy chunks.
 */
export default new ContainerModule(bind => {
    bind(LogContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();

    bind(GitLogSelectionImpl).toSelf().inSingletonScope();
    bind(GitLogSelection).toService(GitLogSelectionImpl);

    bind(GitLogTab).toSelf().inSingletonScope();
    bind(GitToolWindowTab).toService(GitLogTab);

    bind(LogActionsLoader).toSelf().inSingletonScope();
    bind(LogCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(LogCommandContribution);
    bind(MenuContribution).toService(LogCommandContribution);
});
