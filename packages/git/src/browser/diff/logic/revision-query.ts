import type { GitOpenDiffArgs, GitRevisionQuery } from '../../git-frontend-api.js';

/**
 * Pure helpers for `forge-git:` revision URIs and diff titles. No Theia / Monaco imports, so they are
 * unit-tested in plain mocha.
 */

/** The working copy pseudo revision of a diff's right side. */
export const WORKING_COPY = 'working';
export const DEFAULT_LEFT_REF = 'HEAD';
/** The index revision (`git show :path`). */
export const INDEX_REF = ':';

export function encodeRevisionQuery(query: GitRevisionQuery): string {
    return JSON.stringify({ repo: query.repo, path: query.path, ref: query.ref });
}

/** undefined for a query that was not written by encodeRevisionQuery. */
export function decodeRevisionQuery(query: string): GitRevisionQuery | undefined {
    if (!query) {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(query);
    } catch {
        return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null) {
        return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const { repo, path, ref } = record;
    if (typeof repo !== 'string' || typeof path !== 'string' || typeof ref !== 'string' || !repo || !path || !ref) {
        return undefined;
    }
    return { repo, path, ref };
}

const FULL_OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/** First 7 characters of a commit id. */
export function shortOid(oid: string): string {
    return oid.substring(0, 7);
}

/** "HEAD", "Index", "Working copy", "a41f9c2", "origin/main". */
export function revisionLabel(ref: string): string {
    if (ref === WORKING_COPY) {
        return 'Working copy';
    }
    if (ref === INDEX_REF) {
        return 'Index';
    }
    return FULL_OID.test(ref) ? shortOid(ref) : ref;
}

/** Tab title of a diff editor: "user.service.ts (HEAD ↔ Working copy)". */
export function diffTitle(fileName: string, leftRef: string, rightRef: string): string {
    return `${fileName} (${revisionLabel(leftRef)} ↔ ${revisionLabel(rightRef)})`;
}

export interface DiffSides {
    readonly leftRef: string;
    readonly rightRef: string;
    /** Path of the left side (the old path of a rename). */
    readonly leftPath: string;
    readonly rightPath: string;
    readonly selectHunks: boolean;
}

/** Fills the defaults of GitOpenDiffArgs: HEAD ↔ working copy, hunk checkboxes for exactly that pair. */
export function resolveDiffSides(args: GitOpenDiffArgs): DiffSides {
    const leftRef = args.left || DEFAULT_LEFT_REF;
    const rightRef = args.right || WORKING_COPY;
    const hunksPossible = rightRef === WORKING_COPY && leftRef === DEFAULT_LEFT_REF;
    return {
        leftRef,
        rightRef,
        leftPath: args.origPath || args.path,
        rightPath: args.path,
        // Hunk ids come from `git diff HEAD -- path`, so checkboxes only make sense for HEAD ↔ working copy.
        selectHunks: hunksPossible && args.selectHunks !== false
    };
}

/** File name part of a '/'-separated path. */
export function fileName(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

/** Absolute path of a repository-relative path. */
export function joinRepoPath(repo: string, path: string): string {
    const base = repo.length > 1 && repo.endsWith('/') ? repo.substring(0, repo.length - 1) : repo;
    return base === '/' ? `/${path}` : `${base}/${path}`;
}

/** Repository-relative path of an absolute path inside `repo`; undefined when outside. */
export function relativeRepoPath(repo: string, absolute: string): string | undefined {
    const base = repo.length > 1 && repo.endsWith('/') ? repo.substring(0, repo.length - 1) : repo;
    const prefix = base === '/' ? '/' : `${base}/`;
    return absolute.startsWith(prefix) && absolute.length > prefix.length ? absolute.substring(prefix.length) : undefined;
}
