import type { GitOperation } from '../../common/git-protocol.js';
import type { GitCommitActionArgs } from '../git-frontend-api.js';

/** The frontend container, for the lazily loaded rewrite UI. */
export const RewriteContainer = Symbol('RewriteContainer');

/** Internal command (no palette entry): the Continue / Skip / Abort menu of the operation status item. */
export const REWRITE_OPERATION_MENU_COMMAND = 'forge.git.rewrite.operationMenu';

/** Status bar id of the «Rebasing main (2/5)» item. */
export const REWRITE_OPERATION_STATUS_ID = 'forge-git-operation';

/** The lazily loaded part of the rewrite module (ui/rewrite-ui.ts): dialogs, operations, notifications. */
export interface RewriteUi {
    cherryPick(args: GitCommitActionArgs): Promise<void>;
    revert(args: GitCommitActionArgs): Promise<void>;
    resetToCommit(args: GitCommitActionArgs): Promise<void>;
    interactiveRebase(args: GitCommitActionArgs): Promise<void>;
    continueOperation(repo: string): Promise<void>;
    abortOperation(repo: string): Promise<void>;
    skipOperation(repo: string): Promise<void>;
    /** Quick pick with Continue / Skip / Abort of the operation in progress. */
    showOperationMenu(repo: string): Promise<void>;
}

/** Operations continue / abort apply to (bisect is not ours). */
export type RewriteOperation = Exclude<GitOperation, 'bisect'>;

export function isRewriteOperation(operation: GitOperation | undefined): operation is RewriteOperation {
    return operation === 'merge' || operation === 'rebase' || operation === 'cherry-pick' || operation === 'revert';
}

/** «Rebase», «Merge», «Cherry-Pick», «Revert». */
export function operationTitle(operation: RewriteOperation): string {
    switch (operation) {
        case 'merge': return 'Merge';
        case 'rebase': return 'Rebase';
        case 'cherry-pick': return 'Cherry-Pick';
        case 'revert': return 'Revert';
    }
}

/** skip applies to rebase, cherry-pick and revert, not to a merge. */
export function canSkip(operation: GitOperation | undefined): boolean {
    return operation === 'rebase' || operation === 'cherry-pick' || operation === 'revert';
}

/** Progress of a rebase read from the git dir (rebase-merge/msgnum, end, head-name). */
export interface RebaseProgress {
    readonly branch?: string;
    readonly step?: number;
    readonly total?: number;
}

/** «Rebasing main (2/5)», «Merging into main», «Cherry-picking», «Reverting». */
export function operationStatusText(operation: RewriteOperation, head: string | undefined, progress: RebaseProgress | undefined): string {
    switch (operation) {
        case 'rebase': {
            const branch = progress?.branch ?? head;
            const steps = progress?.step !== undefined && progress.total !== undefined ? ` (${progress.step}/${progress.total})` : '';
            return `Rebasing${branch ? ` ${branch}` : ''}${steps}`;
        }
        case 'merge': return head ? `Merging into ${head}` : 'Merging';
        case 'cherry-pick': return 'Cherry-picking';
        case 'revert': return 'Reverting';
    }
}

/** Parses rebase-merge/{head-name,msgnum,end} (or rebase-apply/{head-name,next,last}) contents. */
export function parseRebaseProgress(headName: string | undefined, step: string | undefined, total: string | undefined): RebaseProgress {
    const branch = headName?.trim().replace(/^refs\/heads\//, '') || undefined;
    const stepNumber = Number.parseInt(step?.trim() ?? '', 10);
    const totalNumber = Number.parseInt(total?.trim() ?? '', 10);
    const valid = Number.isFinite(stepNumber) && Number.isFinite(totalNumber) && totalNumber > 0;
    return {
        ...(branch && branch !== 'detached HEAD' ? { branch } : {}),
        ...(valid ? { step: Math.min(stepNumber, totalNumber), total: totalNumber } : {})
    };
}

export function isCommitActionArgs(arg: unknown): arg is GitCommitActionArgs {
    if (typeof arg !== 'object' || arg === null) {
        return false;
    }
    const candidate = arg as Partial<GitCommitActionArgs>;
    return typeof candidate.repo === 'string' && Array.isArray(candidate.oids) && candidate.oids.length > 0
        && candidate.oids.every(oid => typeof oid === 'string');
}
