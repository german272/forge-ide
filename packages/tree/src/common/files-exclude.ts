/**
 * Names hidden from the project tree, from the `files.exclude` preference. Stage 2 supports the
 * patterns Theia and VS Code ship by default — `**\/name` and plain `name` — which hide entries
 * by exact name anywhere in the tree. Other globs are ignored for now.
 */
export function excludedNamesFromGlobs(globs: unknown): Set<string> {
    const names = new Set<string>();
    if (typeof globs !== 'object' || globs === null) {
        return names;
    }
    for (const [pattern, enabled] of Object.entries(globs as Record<string, unknown>)) {
        if (enabled !== true) {
            continue;
        }
        const name = pattern.startsWith('**/') ? pattern.substring(3) : pattern;
        if (name && !/[*?[\]{}/!]/.test(name)) {
            names.add(name);
        }
    }
    return names;
}
