import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandContribution } from '@theia/core/lib/common/command';
import { MergeContainer } from './merge-api.js';
import { MergeContribution } from './merge-contribution.js';

/**
 * Stage 6 «merge»: the conflicts dialog (Accept Yours / Accept Theirs / Merge…) and the three-pane merge
 * editor. At startup only the commands (SHOW_CONFLICTS, OPEN_MERGE) and a status listener exist; the dialog
 * and the editor load with a dynamic import (ui/merge-ui.ts, its CSS with it). See docs/stage6-design.md.
 */
export default new ContainerModule(bind => {
    bind(MergeContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(MergeContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(MergeContribution);
    bind(FrontendApplicationContribution).toService(MergeContribution);
});
