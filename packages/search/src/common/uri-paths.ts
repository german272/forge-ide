/** String helpers for `file:///` URIs, so the pure logic needs no Theia URI class. */

function trimSlash(uri: string): string {
    return uri.endsWith('/') ? uri.substring(0, uri.length - 1) : uri;
}

function decode(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/** Path of `fileUri` relative to `rootUri` (decoded, forward slashes), or the full path when outside. */
export function relativePath(rootUri: string, fileUri: string): string {
    const root = trimSlash(rootUri);
    if (root && fileUri.startsWith(root + '/')) {
        return decode(fileUri.substring(root.length + 1));
    }
    return decode(fileUri.replace(/^file:\/\//, ''));
}

export function baseName(uri: string): string {
    const trimmed = trimSlash(uri);
    return decode(trimmed.substring(trimmed.lastIndexOf('/') + 1));
}

/** Folder part of a relative path ('' for files in the root). */
export function dirName(path: string): string {
    const index = path.lastIndexOf('/');
    return index === -1 ? '' : path.substring(0, index);
}

/** The root containing the file (longest match), or ''. */
export function rootOf(fileUri: string, rootUris: readonly string[]): string {
    let best = '';
    for (const root of rootUris) {
        const trimmed = trimSlash(root);
        if ((fileUri === trimmed || fileUri.startsWith(trimmed + '/')) && trimmed.length > best.length) {
            best = trimmed;
        }
    }
    return best;
}
