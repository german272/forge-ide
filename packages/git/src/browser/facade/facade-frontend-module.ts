import { ContainerModule } from '@theia/core/shared/inversify';
import { CommandContribution } from '@theia/core/lib/common/command';
import { GitFacadeContribution } from './facade-contribution.js';

/**
 * Stage 6: frontend side of the `vscode.git` facade for plugins (GitLens…), see docs/stage6-design.md
 * «Git-фасад для плагинов» and packages/git/vscode-extension. Startup cost: two hidden commands; the event
 * bridge starts only when the facade extension asks for the state.
 */
export default new ContainerModule(bind => {
    bind(GitFacadeContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(GitFacadeContribution);
});
