/**
 * Pure helpers for `forge-shelf:` URIs (the read-only sides of a shelved file's diff) and for labels of
 * the Stash / Shelf tabs. No Theia imports: unit-tested in plain mocha.
 */

export type ShelfSide = 'before' | 'after';

export interface ShelfQuery {
    readonly projectId: string;
    readonly shelfId: string;
    /** Repository-relative path in the shelf. */
    readonly path: string;
    readonly side: ShelfSide;
}

export function encodeShelfQuery(query: ShelfQuery): string {
    return JSON.stringify({ projectId: query.projectId, shelfId: query.shelfId, path: query.path, side: query.side });
}

/** undefined for a query not written by encodeShelfQuery. */
export function decodeShelfQuery(query: string): ShelfQuery | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(query);
    } catch {
        return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null) {
        return undefined;
    }
    const { projectId, shelfId, path, side } = parsed as Record<string, unknown>;
    if (typeof projectId !== 'string' || typeof shelfId !== 'string' || typeof path !== 'string' || !projectId || !shelfId || !path
        || (side !== 'before' && side !== 'after')) {
        return undefined;
    }
    return { projectId, shelfId, path, side };
}

/** "Today 14:05", "Yesterday 09:12", "12 Mar 14:05", "12 Mar 2024" (older than this year). */
export function formatEntryDate(ms: number, now: number = Date.now()): string {
    const date = new Date(ms);
    const today = new Date(now);
    const pad = (value: number) => String(value).padStart(2, '0');
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (ms >= startOfToday && ms < startOfToday + 86_400_000) {
        return `Today ${time}`;
    }
    if (ms >= startOfToday - 86_400_000 && ms < startOfToday) {
        return `Yesterday ${time}`;
    }
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = `${date.getDate()} ${months[date.getMonth()]}`;
    return date.getFullYear() === today.getFullYear() ? `${day} ${time}` : `${day} ${date.getFullYear()}`;
}

/** Name of the shelf a «Shelve Changes…» dialog proposes: the changelist name, else "Shelved changes". */
export function defaultShelfName(changelistName: string | undefined): string {
    const name = changelistName?.trim();
    return name ? name : 'Shelved changes';
}

/** Short revision for diff titles of stash files ("1a2b3c4d5e"). */
export function shortStashOid(oid: string): string {
    return oid.substring(0, 10);
}

/** Left / right revisions of a stash file's diff: base commit ↔ stash commit; untracked files live in ^3. */
export function stashDiffRefs(oid: string, kind: string): { readonly left: string; readonly right: string } {
    const short = shortStashOid(oid);
    return kind === 'untracked' ? { left: `${short}^1`, right: `${short}^3` } : { left: `${short}^1`, right: short };
}
