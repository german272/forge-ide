/**
 * Rows of the Installed tab of the Plugins window (stage 7): group headers and plugins, filtered by the search
 * query. Pure, so the grouping and the query syntax are unit-tested; the window virtualizes the rows.
 */

export type PluginGroup = 'enabled' | 'disabled' | 'disabledForProject' | 'recommended';

export const PLUGIN_GROUP_ORDER: readonly PluginGroup[] = ['enabled', 'disabled', 'disabledForProject', 'recommended'];

export const PLUGIN_GROUP_LABELS: Readonly<Record<PluginGroup, string>> = {
    enabled: 'Enabled',
    disabled: 'Disabled',
    disabledForProject: 'Disabled for This Project',
    recommended: 'Recommended'
};

export interface InstalledPluginInfo {
    /** Unversioned lower-case id `publisher.name`. */
    readonly id: string;
    readonly version: string;
    readonly displayName: string;
    readonly description: string;
    readonly publisher: string;
    readonly builtin: boolean;
    readonly disabledGlobally: boolean;
    readonly disabledForProject: boolean;
}

export interface RecommendedPluginInfo {
    readonly id: string;
    readonly displayName?: string;
    readonly description?: string;
    readonly publisher?: string;
}

export type PluginListRow =
    | { readonly kind: 'group'; readonly group: PluginGroup; readonly label: string; readonly count: number }
    | { readonly kind: 'plugin'; readonly group: PluginGroup; readonly id: string };

export type PluginQueryFilter = 'builtin' | 'user' | 'recommended' | 'enabled' | 'disabled';

const FILTERS: ReadonlySet<string> = new Set<PluginQueryFilter>(['builtin', 'user', 'recommended', 'enabled', 'disabled']);

export interface PluginQuery {
    /** Lower-case words that must all occur in the id, name, publisher or description. */
    readonly words: readonly string[];
    readonly filters: ReadonlySet<PluginQueryFilter>;
}

/** `@recommended`, `@builtin`, `@user`, `@enabled`, `@disabled` (VS Code's syntax) plus free text. */
export function parsePluginQuery(query: string): PluginQuery {
    const words: string[] = [];
    const filters = new Set<PluginQueryFilter>();
    for (const token of query.trim().toLowerCase().split(/\s+/)) {
        if (!token) {
            continue;
        }
        if (token.startsWith('@')) {
            const name = token.slice(1);
            if (FILTERS.has(name)) {
                filters.add(name as PluginQueryFilter);
            }
            continue;
        }
        words.push(token);
    }
    return { words, filters };
}

/** The query without its `@` filters (what goes to Open VSX). */
export function queryText(query: string): string {
    return parsePluginQuery(query).words.join(' ');
}

function matchesWords(fields: readonly (string | undefined)[], words: readonly string[]): boolean {
    if (words.length === 0) {
        return true;
    }
    const haystack = fields.filter((field): field is string => !!field).join('\n').toLowerCase();
    return words.every(word => haystack.includes(word));
}

export function groupOf(plugin: InstalledPluginInfo): PluginGroup {
    if (plugin.disabledGlobally) {
        return 'disabled';
    }
    return plugin.disabledForProject ? 'disabledForProject' : 'enabled';
}

function installedMatches(plugin: InstalledPluginInfo, query: PluginQuery): boolean {
    const { filters } = query;
    if (filters.has('recommended')) {
        return false;
    }
    if (filters.has('builtin') && !plugin.builtin) {
        return false;
    }
    if (filters.has('user') && plugin.builtin) {
        return false;
    }
    const group = groupOf(plugin);
    if (filters.has('enabled') && group !== 'enabled') {
        return false;
    }
    if (filters.has('disabled') && group === 'enabled') {
        return false;
    }
    return matchesWords([plugin.id, plugin.displayName, plugin.publisher, plugin.description], query.words);
}

function recommendedMatches(plugin: RecommendedPluginInfo, query: PluginQuery): boolean {
    const { filters } = query;
    if (filters.has('builtin') || filters.has('user') || filters.has('enabled') || filters.has('disabled')) {
        return false;
    }
    return matchesWords([plugin.id, plugin.displayName, plugin.publisher, plugin.description], query.words);
}

function compareByName(a: { displayName?: string; id: string }, b: { displayName?: string; id: string }): number {
    return (a.displayName || a.id).localeCompare(b.displayName || b.id, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
}

/**
 * Installed tab rows: «Enabled», «Disabled», «Disabled for This Project», «Recommended» (recommended plugins
 * that are not installed), each sorted by name; empty groups are left out.
 */
export function buildInstalledRows(installed: readonly InstalledPluginInfo[], recommended: readonly RecommendedPluginInfo[], query: string): PluginListRow[] {
    const parsed = parsePluginQuery(query);
    const byGroup = new Map<PluginGroup, { id: string; displayName?: string }[]>();
    for (const plugin of installed) {
        if (installedMatches(plugin, parsed)) {
            const group = groupOf(plugin);
            const list = byGroup.get(group) ?? [];
            list.push(plugin);
            byGroup.set(group, list);
        }
    }
    const installedIds = new Set(installed.map(plugin => plugin.id.toLowerCase()));
    const missing = recommended.filter(plugin => !installedIds.has(plugin.id.toLowerCase()) && recommendedMatches(plugin, parsed));
    if (missing.length > 0) {
        byGroup.set('recommended', [...missing]);
    }
    const rows: PluginListRow[] = [];
    for (const group of PLUGIN_GROUP_ORDER) {
        const list = byGroup.get(group);
        if (!list || list.length === 0) {
            continue;
        }
        if (group !== 'recommended') {
            list.sort(compareByName);
        }
        rows.push({ kind: 'group', group, label: PLUGIN_GROUP_LABELS[group], count: list.length });
        for (const plugin of list) {
            rows.push({ kind: 'plugin', group, id: plugin.id });
        }
    }
    return rows;
}

/** Index of the next plugin row from `index` in `direction` (headers are skipped); -1 when there is none. */
export function nextPluginRow(rows: readonly { readonly kind: string }[], index: number, direction: 1 | -1): number {
    for (let next = index + direction; next >= 0 && next < rows.length; next += direction) {
        if (rows[next].kind !== 'group') {
            return next;
        }
    }
    return -1;
}
