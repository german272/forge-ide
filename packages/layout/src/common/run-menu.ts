/** Run configuration dropdown of the title bar (pure logic). */

import type { RunConfiguration } from './run-group.js';

export interface RunMenuGroup {
    readonly title: string;
    readonly items: readonly RunConfiguration[];
}

export const PINNED_GROUP_TITLE = 'Pinned';
export const DEFAULT_GROUP_TITLE = 'Configurations';

/** Configurations whose name (or, failing that, command) contains `query`, name matches first. */
export function filterConfigurations(configurations: readonly RunConfiguration[], query: string): RunConfiguration[] {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) {
        return [...configurations];
    }
    const byLabel = configurations.filter(configuration => configuration.label.toLowerCase().includes(needle));
    const byDetail = configurations.filter(configuration =>
        !byLabel.includes(configuration) && (configuration.detail ?? '').toLowerCase().includes(needle));
    return [...byLabel, ...byDetail];
}

/** Pinned first, then one group per source in order of first appearance. */
export function groupConfigurations(configurations: readonly RunConfiguration[]): RunMenuGroup[] {
    const groups = new Map<string, RunConfiguration[]>();
    const add = (title: string, configuration: RunConfiguration) => {
        const items = groups.get(title);
        if (items) {
            items.push(configuration);
        } else {
            groups.set(title, [configuration]);
        }
    };
    const pinned = configurations.filter(configuration => configuration.pinned);
    pinned.forEach(configuration => add(PINNED_GROUP_TITLE, configuration));
    configurations.filter(configuration => !configuration.pinned)
        .forEach(configuration => add(configuration.source || DEFAULT_GROUP_TITLE, configuration));
    return Array.from(groups, ([title, items]) => ({ title, items }));
}

export type RunMenuMove = 'up' | 'down' | 'home' | 'end';

/** Next active row for a navigation key; wraps around like WebStorm popups. */
export function moveActive(ids: readonly string[], activeId: string | undefined, move: RunMenuMove): string | undefined {
    if (ids.length === 0) {
        return undefined;
    }
    const index = activeId === undefined ? -1 : ids.indexOf(activeId);
    switch (move) {
        case 'home': return ids[0];
        case 'end': return ids[ids.length - 1];
        case 'down': return ids[index < 0 ? 0 : (index + 1) % ids.length];
        case 'up': return ids[index < 0 ? ids.length - 1 : (index - 1 + ids.length) % ids.length];
    }
}

/** Keeps the active row if it is still listed, else the selected one, else the first. */
export function resolveActive(ids: readonly string[], activeId: string | undefined, selectedId: string | undefined): string | undefined {
    if (activeId !== undefined && ids.includes(activeId)) {
        return activeId;
    }
    if (selectedId !== undefined && ids.includes(selectedId)) {
        return selectedId;
    }
    return ids[0];
}

/**
 * The command only repeats the name (`yarn build` for `build`, `npm run dev` for `dev`, `make all`
 * for `all`): one or two words before the name. Such commands stay in the tooltip only.
 */
export function isRedundantDetail(label: string, detail: string): boolean {
    const words = detail.trim().split(/\s+/);
    return words.length >= 2 && words.length <= 3 && words[words.length - 1] === label;
}
