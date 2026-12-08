import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { GitProjectIdProvider } from '../browser/core/git-project-id.js';
import { GitProjectsBridge, ProjectServiceIdProvider } from './git-projects-bridge.js';

/** Electron-only glue with @forge/projects: the blue dot on the project tab and the changelists project id. */
export default new ContainerModule(bind => {
    bind(GitProjectsBridge).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(GitProjectsBridge);
    bind(ProjectServiceIdProvider).toSelf().inSingletonScope();
    bind(GitProjectIdProvider).toService(ProjectServiceIdProvider);
});
