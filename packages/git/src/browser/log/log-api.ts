import type { MenuPath } from '@theia/core/lib/common/menu';
import type { GitToolWindowTabView } from '../branches/branches-api.js';
import type { GitCommitActionArgs, GitShowInLogArgs } from '../git-frontend-api.js';

/**
 * Symbols and small interfaces of log-frontend-module (stage 6 «Log»). Everything here is loaded at
 * startup; the Log view and the commit actions are lazily loaded chunks (`ui/`).
 */

/** The DI container, for the lazily loaded UI to resolve its services from. */
export const LogContainer = Symbol('ForgeLogContainer');

/** Context menu of the Log rows (Theia MenuModelRegistry path). */
export const LOG_CONTEXT_MENU: MenuPath = ['forge-git-log-context-menu'];
export namespace LogMenuGroups {
    export const CHECKOUT = [...LOG_CONTEXT_MENU, '1_checkout'];
    export const REWRITE = [...LOG_CONTEXT_MENU, '2_rewrite'];
    export const COMPARE = [...LOG_CONTEXT_MENU, '3_compare'];
}

/** The Log tab content (ui/log-view.ts). */
export interface LogView extends GitToolWindowTabView {
    /** Selects and reveals a commit, loading pages until it is found; false when it is not in the Log. */
    reveal(args: GitShowInLogArgs): Promise<boolean>;
}

/** Commit actions of the Log (ui/log-actions.ts), loaded on the first command. */
export interface LogActions {
    checkoutRevision(args: GitCommitActionArgs): Promise<void>;
    newBranch(args: GitCommitActionArgs): Promise<void>;
    newTag(args: GitCommitActionArgs): Promise<void>;
    compareWithLocal(args: GitCommitActionArgs): Promise<void>;
    copyRevision(args: GitCommitActionArgs): Promise<void>;
}

export function isCommitActionArgs(arg: unknown): arg is GitCommitActionArgs {
    if (typeof arg !== 'object' || arg === null) {
        return false;
    }
    const { repo, oids } = arg as Partial<GitCommitActionArgs>;
    return typeof repo === 'string' && Array.isArray(oids) && oids.length > 0 && oids.every(oid => typeof oid === 'string');
}

export function isShowInLogArgs(arg: unknown): arg is GitShowInLogArgs {
    if (typeof arg !== 'object' || arg === null) {
        return false;
    }
    const { repo, oid } = arg as Partial<GitShowInLogArgs>;
    return typeof repo === 'string' && typeof oid === 'string' && oid.length > 0;
}
