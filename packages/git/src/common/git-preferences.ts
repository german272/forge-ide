import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';
import type { GitPullMode } from './git-protocol.js';

/** Background fetch interval in minutes, 0 = off (spec: «раз в 10 минут, настраивается и выключается»). */
export const AUTO_FETCH_MINUTES_PREFERENCE = 'forge.git.autoFetchMinutes';
/** Pull / Update Project mode (spec: «merge или rebase, выбор по умолчанию в настройках»). */
export const PULL_MODE_PREFERENCE = 'forge.git.pullMode';
/** Commit options (the gear next to the Commit button), remembered between commits. */
export const COMMIT_RUN_HOOKS_PREFERENCE = 'forge.git.commit.runHooks';
export const COMMIT_CHECK_TODO_PREFERENCE = 'forge.git.commit.checkTodo';
export const COMMIT_REFORMAT_PREFERENCE = 'forge.git.commit.reformatCode';
export const COMMIT_OPTIMIZE_IMPORTS_PREFERENCE = 'forge.git.commit.optimizeImports';
/** Diff viewer toggles, remembered. */
export const DIFF_SIDE_BY_SIDE_PREFERENCE = 'forge.git.diff.sideBySide';
export const DIFF_IGNORE_WHITESPACE_PREFERENCE = 'forge.git.diff.ignoreWhitespace';
export const DIFF_COLLAPSE_UNCHANGED_PREFERENCE = 'forge.git.diff.collapseUnchanged';

export const DEFAULT_AUTO_FETCH_MINUTES = 10;
export const DEFAULT_PULL_MODE: GitPullMode = 'merge';

export const gitPreferenceSchema: PreferenceSchema = {
    properties: {
        [AUTO_FETCH_MINUTES_PREFERENCE]: {
            type: 'number', minimum: 0, default: DEFAULT_AUTO_FETCH_MINUTES,
            description: 'Run `git fetch --all --prune` in the background every this many minutes. 0 turns it off.',
            scope: PreferenceScope.Folder
        },
        [PULL_MODE_PREFERENCE]: {
            type: 'string', enum: ['merge', 'rebase'], default: DEFAULT_PULL_MODE,
            description: 'How Update Project (Ctrl+T) and Pull integrate incoming commits.',
            scope: PreferenceScope.Folder
        },
        [COMMIT_RUN_HOOKS_PREFERENCE]: {
            type: 'boolean', default: true, description: 'Run git hooks on commit (off = --no-verify).', scope: PreferenceScope.Folder
        },
        [COMMIT_CHECK_TODO_PREFERENCE]: {
            type: 'boolean', default: false, description: 'Before committing, warn about added lines with TODO / FIXME.', scope: PreferenceScope.Folder
        },
        [COMMIT_REFORMAT_PREFERENCE]: {
            type: 'boolean', default: false, description: 'Before committing, format the committed files that are open in editors.', scope: PreferenceScope.Folder
        },
        [COMMIT_OPTIMIZE_IMPORTS_PREFERENCE]: {
            type: 'boolean', default: false, description: 'Before committing, organize imports in the committed files that are open in editors.', scope: PreferenceScope.Folder
        },
        [DIFF_SIDE_BY_SIDE_PREFERENCE]: {
            type: 'boolean', default: true, description: 'Diff viewer: side-by-side (true) or unified (false).', scope: PreferenceScope.Default
        },
        [DIFF_IGNORE_WHITESPACE_PREFERENCE]: {
            type: 'boolean', default: false, description: 'Diff viewer: ignore leading/trailing whitespace changes.', scope: PreferenceScope.Default
        },
        [DIFF_COLLAPSE_UNCHANGED_PREFERENCE]: {
            type: 'boolean', default: true, description: 'Diff viewer: collapse unchanged regions.', scope: PreferenceScope.Default
        }
    }
};

export const GitPreferenceContribution = Symbol('GitPreferenceContribution');

/** Bound in the frontend (git-frontend-module) only: the backend gets GitSettings via GitServer.updateSettings. */
export function bindGitPreferences(bind: interfaces.Bind): void {
    bind(GitPreferenceContribution).toConstantValue({ schema: gitPreferenceSchema });
    bind(PreferenceContribution).toService(GitPreferenceContribution);
}
