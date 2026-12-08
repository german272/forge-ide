import type { GitMergeArgs } from '../git-frontend-api.js';

/** The DI container, for the lazily loaded merge UI chunk to resolve its services from. */
export const MergeContainer = Symbol('ForgeMergeContainer');

/** What the lazily loaded `ui/merge-ui.js` chunk offers to the eager contribution. */
export interface MergeUi {
    /** The conflicts dialog of a repository (focuses it when it is already open). */
    showConflicts(repo: string): Promise<void>;
    /** The three-pane merge of one conflicted file (activates it when it is already open). */
    openMerge(args: GitMergeArgs): Promise<void>;
}
