import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandContribution } from '@theia/core/lib/common/command';
import { GitOperationBanner } from '../git-frontend-api.js';
import { RewriteOperationStatus } from './operation-status.js';
import { RewriteContainer } from './rewrite-api.js';
import { RewriteCommandContribution, RewriteUiLoader } from './rewrite-contribution.js';

/**
 * Stage 6 «rewrite» (docs/stage6-design.md): Cherry-Pick, Revert Commit, Reset Current Branch to Here…,
 * Interactive Rebase from Here…, Continue / Abort / Skip, and the «Rebasing main (2/5)» status bar item.
 * At startup only the commands and the status listener exist; dialogs and operations are a lazy chunk.
 */
export default new ContainerModule(bind => {
    bind(RewriteContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(RewriteUiLoader).toSelf().inSingletonScope();
    bind(RewriteCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(RewriteCommandContribution);
    bind(RewriteOperationStatus).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(RewriteOperationStatus);
    // The banner at the top of the Commit tool window shows the same operation.
    bind(GitOperationBanner).toService(RewriteOperationStatus);
});
