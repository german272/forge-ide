/**
 * NODE_OPTIONS editing for the profiler hook: the backend appends `--require "<hook>"`, the hook removes the
 * same text from its own `process.env` so processes spawned by plugins (language servers) don't load it.
 */

/** Double-quoted NODE_OPTIONS value: Node accepts quotes with backslash escapes (paths with spaces, e.g. "Forge IDE.app"). */
export function quoteNodeOption(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function requireOption(hookPath: string): string {
    return `--require ${quoteNodeOption(hookPath)}`;
}

/** NODE_OPTIONS with the hook preloaded; keeps whatever was there. */
export function withRequire(existing: string | undefined, hookPath: string): string {
    const option = requireOption(hookPath);
    const current = existing?.trim();
    if (!current) {
        return option;
    }
    return current.includes(option) ? current : `${current} ${option}`;
}

/** NODE_OPTIONS without the hook; undefined when nothing else remains. */
export function withoutRequire(existing: string | undefined, hookPath: string): string | undefined {
    if (existing === undefined) {
        return undefined;
    }
    const rest = existing.split(requireOption(hookPath)).map(part => part.trim()).filter(part => part.length > 0).join(' ');
    return rest || undefined;
}
