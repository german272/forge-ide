/** Pure path helpers of the facade (absolute POSIX paths, macOS only). */

export function trimSlash(path: string): string {
    return path.length > 1 && path.endsWith('/') ? path.substring(0, path.length - 1) : path;
}

export function isEqualOrInside(path: string, parent: string): boolean {
    const root = trimSlash(parent);
    const target = trimSlash(path);
    return target === root || target.startsWith(root === '/' ? '/' : `${root}/`);
}

/**
 * Repository-relative path of `path` (absolute inside `root`, or already relative); undefined for an absolute
 * path outside the repository. The root itself is '.'.
 */
export function toRepoRelative(root: string, path: string): string | undefined {
    if (!path.startsWith('/')) {
        return path.replace(/^\.\//, '') || '.';
    }
    const base = trimSlash(root);
    const target = trimSlash(path);
    if (target === base) {
        return '.';
    }
    const prefix = base === '/' ? '/' : `${base}/`;
    return target.startsWith(prefix) ? target.substring(prefix.length) : undefined;
}

export function joinRepoPath(root: string, relative: string): string {
    const base = trimSlash(root);
    if (!relative || relative === '.') {
        return base;
    }
    return base === '/' ? `/${relative}` : `${base}/${relative}`;
}

/** The deepest root containing `path`. */
export function deepestRoot(roots: Iterable<string>, path: string): string | undefined {
    let best: string | undefined;
    for (const root of roots) {
        if (isEqualOrInside(path, root) && (best === undefined || root.length > best.length)) {
            best = root;
        }
    }
    return best;
}

/**
 * The git binary like VS Code's `git.path`: the configured path (string or list, first executable wins), else
 * the first `git` on PATH, else plain 'git'.
 */
export function resolveGitPath(configured: unknown, pathEnv: string | undefined, isExecutable: (path: string) => boolean): string {
    const candidates = typeof configured === 'string' ? [configured] : Array.isArray(configured) ? configured.filter((c): c is string => typeof c === 'string') : [];
    for (const candidate of candidates) {
        if (candidate && isExecutable(candidate)) {
            return candidate;
        }
    }
    for (const dir of (pathEnv ?? '').split(':')) {
        if (dir) {
            const candidate = joinRepoPath(dir, 'git');
            if (isExecutable(candidate)) {
                return candidate;
            }
        }
    }
    return 'git';
}
