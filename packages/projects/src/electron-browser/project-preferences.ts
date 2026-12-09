import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';
import { DEFAULT_PROJECTS_SETTINGS } from '../common/projects-protocol.js';

export const WARM_LIMIT_PREFERENCE = 'forge.projects.warmLimit';
export const HIBERNATE_AFTER_PREFERENCE = 'forge.projects.hibernateAfterMinutes';

export const projectsPreferenceSchema: PreferenceSchema = {
    properties: {
        [WARM_LIMIT_PREFERENCE]: {
            type: 'number',
            minimum: 1,
            default: DEFAULT_PROJECTS_SETTINGS.warmLimit,
            description: 'How many background projects stay warm (UI kept, switch is instant). '
                + 'The least recently used ones beyond this go to sleep.',
            scope: PreferenceScope.User
        },
        [HIBERNATE_AFTER_PREFERENCE]: {
            type: 'number',
            minimum: 0,
            default: DEFAULT_PROJECTS_SETTINGS.hibernateAfterMs / 60_000,
            description: 'A background project goes to sleep after this many minutes without activation; '
                + '0 = never (it sleeps only beyond the warm limit). Never while a terminal command runs or editors are unsaved.',
            scope: PreferenceScope.User
        }
    }
};

export const ProjectsPreferenceContribution = Symbol('ProjectsPreferenceContribution');

/** Frontend only: main gets the values from the active view through `ProjectsServer.configure`. */
export function bindProjectsPreferences(bind: interfaces.Bind): void {
    bind(ProjectsPreferenceContribution).toConstantValue({ schema: projectsPreferenceSchema });
    bind(PreferenceContribution).toService(ProjectsPreferenceContribution);
}
