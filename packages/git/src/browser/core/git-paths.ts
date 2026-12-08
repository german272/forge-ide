/**
 * Pure path helpers of the git frontend (absolute POSIX paths, macOS only). No Theia imports, so the
 * logic is unit-tested in plain mocha.
 */

/** Removes a trailing slash (but keeps the root '/'). */
export function trimSlash(path: string): string {
    return path.length > 1 && path.endsWith('/') ? path.substring(0, path.length - 1) : path;
}

/** `path` equals `parent` or lies inside it. */
export function isEqualOrInside(path: string, parent: string): boolean {
    const root = trimSlash(parent);
    return path === root || path.startsWith(root === '/' ? '/' : `${root}/`);
}

/** Path of `path` relative to `root` ('' for the root itself); undefined when outside. */
export function relativeTo(root: string, path: string): string | undefined {
    const base = trimSlash(root);
    const target = trimSlash(path);
    if (target === base) {
        return '';
    }
    const prefix = base === '/' ? '/' : `${base}/`;
    return target.startsWith(prefix) ? target.substring(prefix.length) : undefined;
}

/** Joins a root and a '/'-separated relative path. */
export function joinPath(root: string, relative: string): string {
    const base = trimSlash(root);
    if (!relative) {
        return base;
    }
    return base === '/' ? `/${relative}` : `${base}/${relative}`;
}

/** Folder part of a '/'-separated path ('' at the top). */
export function dirname(path: string): string {
    const index = path.lastIndexOf('/');
    return index < 0 ? '' : path.substring(0, index);
}

export function basename(path: string): string {
    return path.substring(path.lastIndexOf('/') + 1);
}

/** The deepest of `roots` containing `path`. */
export function deepestRoot<T extends { readonly root: string }>(items: readonly T[], path: string): T | undefined {
    let best: T | undefined;
    for (const item of items) {
        if (isEqualOrInside(path, item.root) && (!best || item.root.length > best.root.length)) {
            best = item;
        }
    }
    return best;
}

/** Stable short hash (FNV-1a, hex) — the fallback project id for changelists outside a project view. */
export function hashString(text: string): string {
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

/** Changelists id of a project without a ProjectService id. */
export function fallbackProjectId(projectRoot: string): string {
    return `root-${hashString(trimSlash(projectRoot))}`;
}
