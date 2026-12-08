// Minimal glob matching with ripgrep's conventions for search filters, used where the backend is
// not involved (unsaved buffers, scopes computed in the frontend):
// - a pattern without a leading `/` or `**/` matches at any depth (`*.ts` = `**/*.ts`);
// - a pattern matching a folder also matches everything below it (`**/node_modules`);
// - `*`, `?`, `**`, `{a,b}` and `[abc]` work as usual.
export function globToRegExp(pattern: string): RegExp {
    let glob = pattern.trim().replace(/\\/g, '/');
    if (glob.startsWith('/')) {
        glob = glob.substring(1);
    } else if (!glob.startsWith('**/')) {
        glob = '**/' + glob;
    }
    if (glob.endsWith('/')) {
        glob = glob.substring(0, glob.length - 1);
    }
    let source = '';
    let braceDepth = 0;
    for (let index = 0; index < glob.length; index++) {
        const char = glob.charAt(index);
        if (char === '*') {
            if (glob.charAt(index + 1) === '*') {
                if (glob.charAt(index + 2) === '/') {
                    source += '(?:.*/)?';
                    index += 2;
                } else {
                    source += '.*';
                    index += 1;
                }
            } else {
                source += '[^/]*';
            }
        } else if (char === '?') {
            source += '[^/]';
        } else if (char === '{') {
            braceDepth++;
            source += '(?:';
        } else if (char === '}' && braceDepth > 0) {
            braceDepth--;
            source += ')';
        } else if (char === ',' && braceDepth > 0) {
            source += '|';
        } else if (char === '[') {
            const close = glob.indexOf(']', index + 1);
            if (close === -1) {
                source += '\\[';
            } else {
                const body = glob.substring(index + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\');
                source += `[${body}]`;
                index = close;
            }
        } else {
            source += char.replace(/[.+^$()|\]\\]/g, '\\$&');
        }
    }
    return new RegExp(`^${source}(?:/.*)?$`);
}

/** Whether a path relative to a search root (forward slashes) matches any of the globs. */
export function matchesAnyGlob(relativePath: string, globs: readonly RegExp[]): boolean {
    return globs.some(glob => glob.test(relativePath));
}

/** Include/exclude check of the search filters for a relative path. */
export function passesFilters(relativePath: string, include: readonly RegExp[], exclude: readonly RegExp[]): boolean {
    if (matchesAnyGlob(relativePath, exclude)) {
        return false;
    }
    return include.length === 0 || matchesAnyGlob(relativePath, include);
}
