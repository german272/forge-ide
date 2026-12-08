import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { CommandContribution } from '@theia/core/lib/common/command';
import { ResourceResolver } from '@theia/core/lib/common/resource';
import { DiffContainer } from './diff-api.js';
import { ForgeDiffContribution } from './diff-contribution.js';
import { GitRevisionResourceResolver } from './git-revision-resource.js';

/**
 * Diff viewer and change gutter (stage 5). At startup only the `forge-git:` resource resolver, the
 * commands and the editor tracking exist; the diff editor UI and the gutter load with a dynamic import
 * (ui/diff-ui.ts, ui/gutter-ui.ts, their CSS with them).
 */
export default new ContainerModule(bind => {
    bind(GitRevisionResourceResolver).toSelf().inSingletonScope();
    bind(ResourceResolver).toService(GitRevisionResourceResolver);

    bind(DiffContainer).toDynamicValue(ctx => ctx.container).inSingletonScope();
    bind(ForgeDiffContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(ForgeDiffContribution);
    bind(FrontendApplicationContribution).toService(ForgeDiffContribution);
});
