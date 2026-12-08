import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';

export const MAX_FILE_SIZE_PREFERENCE = 'forge.search.maxFileSizeMb';
export const EXCLUDED_FOLDERS_PREFERENCE = 'forge.search.excludedFolders';

export const DEFAULT_MAX_FILE_SIZE_MB = 10;
export const DEFAULT_EXCLUDED_FOLDERS: readonly string[] = ['**/node_modules', '**/dist', '**/.git'];

export const searchPreferenceSchema: PreferenceSchema = {
    properties: {
        [MAX_FILE_SIZE_PREFERENCE]: {
            type: 'number',
            minimum: 1,
            default: DEFAULT_MAX_FILE_SIZE_MB,
            description: 'Find in Files skips files larger than this many megabytes.',
            scope: PreferenceScope.Folder
        },
        [EXCLUDED_FOLDERS_PREFERENCE]: {
            type: 'array',
            items: { type: 'string' },
            default: [...DEFAULT_EXCLUDED_FOLDERS],
            description: 'Globs of project folders Find in Files does not search (in addition to .gitignore, files.exclude and search.exclude). '
                + 'The popup menu item "Search in Excluded Files" includes them.',
            scope: PreferenceScope.Folder
        }
    }
};

export const SearchPreferenceContribution = Symbol('SearchPreferenceContribution');

/** Bound in both the frontend and the backend, like Theia's own preference schemas. */
export function bindSearchPreferences(bind: interfaces.Bind): void {
    bind(SearchPreferenceContribution).toConstantValue({ schema: searchPreferenceSchema });
    bind(PreferenceContribution).toService(SearchPreferenceContribution);
}
