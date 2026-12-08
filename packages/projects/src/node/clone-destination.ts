import * as path from 'path';

/**
 * Repository folder name from a clone URL: the last path segment without `.git`.
 * `https://github.com/org/repo.git/` → `repo`, `git@host:org/repo.git` → `repo`, `/src/repo/.git` → `repo`.
 */
export function repositoryNameFromUrl(url: string): string | undefined {
    let rest = url.trim();
    // Query and fragment of http(s) URLs are not part of the name.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) {
        rest = rest.replace(/[?#].*$/, '');
    }
    const segments = rest.split(/[\\/:]+/).filter(segment => segment.length > 0);
    while (segments.length > 0) {
        const name = segments.pop()!.replace(/\.git$/i, '');
        if (name && name !== '.' && name !== '..') {
            return name;
        }
    }
    return undefined;
}

/** `base`, or `base-2`, `base-3`, … — the first that does not exist. */
export function uniqueDestination(base: string, exists: (candidate: string) => boolean): string {
    if (!exists(base)) {
        return base;
    }
    for (let suffix = 2; ; suffix++) {
        const candidate = `${base}-${suffix}`;
        if (!exists(candidate)) {
            return candidate;
        }
    }
}

/** `<parentDir>/<repository name>` with a unique suffix. */
export function suggestCloneDestination(url: string, parentDir: string, exists: (candidate: string) => boolean): string {
    const name = repositoryNameFromUrl(url) ?? 'repository';
    return uniqueDestination(path.join(parentDir, name), exists);
}
