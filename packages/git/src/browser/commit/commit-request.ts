import type { GitChangeKind, GitCommitFile, GitCommitRequest } from '../../common/git-protocol.js';
import type { HunkResolution } from './commit-selection-model.js';

/** A changed file that may go into the commit. */
export interface CommitCandidate {
    /** Absolute path. */
    readonly path: string;
    /** Repository root. */
    readonly repo: string;
    /** Repository-relative path. */
    readonly relPath: string;
    readonly origPath?: string;
    readonly kind: GitChangeKind;
}

export interface CommitOptions {
    readonly message: string;
    readonly amend: boolean;
    readonly runHooks: boolean;
}

/** Files whose hunks can be picked one by one (not new / deleted / untracked / renamed files). */
export function supportsPartialCommit(kind: GitChangeKind): boolean {
    return kind === 'modified';
}

/**
 * One GitCommitRequest per repository: whole files without `hunks`, partial ones with the included hunk ids.
 * Files resolved to 'none' are left out; repositories without files get no request.
 */
export function buildCommitRequests(
    candidates: readonly CommitCandidate[], resolve: (path: string) => HunkResolution, options: CommitOptions
): GitCommitRequest[] {
    const byRepo = new Map<string, GitCommitFile[]>();
    for (const candidate of candidates) {
        const resolution = resolve(candidate.path);
        if (resolution === 'none') {
            continue;
        }
        const file: GitCommitFile = resolution === 'all' || !supportsPartialCommit(candidate.kind)
            ? (candidate.origPath ? { path: candidate.relPath, origPath: candidate.origPath } : { path: candidate.relPath })
            : { path: candidate.relPath, hunks: [...resolution] };
        const files = byRepo.get(candidate.repo) ?? [];
        files.push(file);
        byRepo.set(candidate.repo, files);
    }
    return Array.from(byRepo, ([repo, files]) => ({
        repo,
        message: options.message,
        files,
        amend: options.amend,
        runHooks: options.runHooks
    }));
}

/** Counts for the summary line. */
export interface HunkCount {
    readonly included: number;
    readonly total: number;
}

/** Included / total hunks of one file from its current hunk ids. */
export function countHunks(hunkIds: readonly string[], isIncluded: (hunkId: string) => boolean): HunkCount {
    let included = 0;
    for (const id of hunkIds) {
        if (isIncluded(id)) {
            included++;
        }
    }
    return { included, total: hunkIds.length };
}
