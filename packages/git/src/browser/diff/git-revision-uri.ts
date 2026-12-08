import { DiffUris } from '@theia/core/lib/browser/diff-uris';
import URI from '@theia/core/lib/common/uri';
import { GIT_REVISION_SCHEME, GitOpenDiffArgs, GitRevisionQuery } from '../git-frontend-api.js';
import {
    decodeRevisionQuery, diffTitle, encodeRevisionQuery, fileName, joinRepoPath, relativeRepoPath, resolveDiffSides, WORKING_COPY
} from './logic/revision-query.js';

/**
 * `forge-git:` URIs: the path is the absolute file path (so Monaco picks the language from the
 * extension), the query is the JSON GitRevisionQuery.
 */
export function revisionUri(query: GitRevisionQuery): URI {
    return URI.fromFilePath(joinRepoPath(query.repo, query.path)).withScheme(GIT_REVISION_SCHEME).withQuery(encodeRevisionQuery(query));
}

export function isRevisionUri(uri: URI): boolean {
    return uri.scheme === GIT_REVISION_SCHEME;
}

export function revisionQueryOf(uri: URI): GitRevisionQuery | undefined {
    return isRevisionUri(uri) ? decodeRevisionQuery(uri.query) : undefined;
}

/** The diff editor URI for OPEN_DIFF arguments (with the tab title as the diff URI's label). */
export function diffUriOf(args: GitOpenDiffArgs): URI {
    const sides = resolveDiffSides(args);
    const left = revisionUri({ repo: args.repo, path: sides.leftPath, ref: sides.leftRef });
    const right = sides.rightRef === WORKING_COPY
        ? URI.fromFilePath(joinRepoPath(args.repo, sides.rightPath))
        : revisionUri({ repo: args.repo, path: sides.rightPath, ref: sides.rightRef });
    return DiffUris.encode(left, right, diffTitle(fileName(args.path), sides.leftRef, sides.rightRef));
}

/**
 * The OPEN_DIFF arguments a Forge diff editor URI was made from (also for diff editors restored with the
 * layout, which carry no arguments); undefined for any other URI.
 */
export function diffArgsOf(uri: URI): GitOpenDiffArgs | undefined {
    if (!DiffUris.isDiffUri(uri)) {
        return undefined;
    }
    let sides: URI[];
    try {
        sides = DiffUris.decode(uri);
    } catch {
        return undefined;
    }
    const [left, right] = sides;
    const leftQuery = left && revisionQueryOf(left);
    if (!leftQuery || !right) {
        return undefined;
    }
    let path: string | undefined;
    let rightRef: string;
    if (right.scheme === 'file') {
        path = relativeRepoPath(leftQuery.repo, right.path.fsPath());
        rightRef = WORKING_COPY;
    } else {
        const rightQuery = revisionQueryOf(right);
        path = rightQuery?.path;
        rightRef = rightQuery?.ref ?? WORKING_COPY;
    }
    if (!path) {
        return undefined;
    }
    return {
        repo: leftQuery.repo,
        path,
        origPath: leftQuery.path !== path ? leftQuery.path : undefined,
        left: leftQuery.ref,
        right: rightRef
    };
}
