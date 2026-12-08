/**
 * `git:` URIs as VS Code's git extension makes them (extensions/git/src/uri.ts): the path of the file, and a
 * JSON query `{ path, ref }` where `ref` is a revision, '' or '~' for the index (VS Code serves the index for
 * staged files and HEAD otherwise, which is the same content), '~N' for merge stage N. Plugins (GitLens) build
 * such URIs themselves and open them in diffs; the facade's file system provider for the `git` scheme serves
 * them. Pure helpers, no `vscode` import.
 */

export const GIT_URI_SCHEME = 'git';

export interface GitUriParams {
    /** Absolute file system path of the file. */
    readonly path: string;
    readonly ref: string;
    readonly submoduleOf?: string;
}

export function gitUriQuery(fsPath: string, ref: string): string {
    return JSON.stringify({ path: fsPath, ref });
}

/** Parses the query of a `git:` URI; undefined when it is not one of ours / VS Code's. */
export function parseGitUriQuery(query: string): GitUriParams | undefined {
    if (!query) {
        return undefined;
    }
    try {
        const value: unknown = JSON.parse(query);
        if (typeof value !== 'object' || value === null) {
            return undefined;
        }
        const record = value as Record<string, unknown>;
        if (typeof record.path !== 'string') {
            return undefined;
        }
        const ref = typeof record.ref === 'string' ? record.ref : '';
        return typeof record.submoduleOf === 'string'
            ? { path: record.path, ref, submoduleOf: record.submoduleOf }
            : { path: record.path, ref };
    } catch {
        return undefined;
    }
}

/**
 * The `<treeish>:<path>` object name for `git show` / `git cat-file` of a file at a VS Code ref:
 * '' / '~' → the index (":path"), '~2' → merge stage 2 (":2:path"), anything else → "ref:path".
 */
export function revisionSpec(ref: string, relativePath: string): string {
    if (ref === '' || ref === '~') {
        return `:${relativePath}`;
    }
    const stage = /^~([0-3])$/.exec(ref);
    if (stage) {
        return `:${stage[1]}:${relativePath}`;
    }
    return `${ref}:${relativePath}`;
}
