import type { GitChangelist, GitChangelistsData } from './git-protocol.js';
import { DEFAULT_CHANGELIST_ID, DEFAULT_CHANGELIST_NAME } from './git-protocol.js';

/**
 * Changelists model: pure functions over immutable GitChangelistsData (the backend stores it, the Commit
 * tool window edits it). Files are absolute paths; a changed file that no list names belongs to the
 * active list. Operations that make no sense (unknown id, duplicate name, deleting the last list) return
 * the data unchanged.
 */

export const MESSAGE_HISTORY_LIMIT = 20;

export function createChangelistsData(): GitChangelistsData {
    return {
        version: 1,
        lists: [{ id: DEFAULT_CHANGELIST_ID, name: DEFAULT_CHANGELIST_NAME, files: [] }],
        activeId: DEFAULT_CHANGELIST_ID,
        messageHistory: []
    };
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/**
 * Validates data read from disk or received over RPC. Repairs what it can (duplicate files, missing
 * active list, history over the limit); returns undefined for anything that is not changelists data.
 */
export function validateChangelists(value: unknown): GitChangelistsData | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1 || !Array.isArray(raw.lists)) {
        return undefined;
    }
    const lists: GitChangelist[] = [];
    const ids = new Set<string>();
    const names = new Set<string>();
    const assigned = new Set<string>();
    for (const item of raw.lists as unknown[]) {
        if (typeof item !== 'object' || item === null) {
            return undefined;
        }
        const list = item as Record<string, unknown>;
        if (typeof list.id !== 'string' || !list.id || typeof list.name !== 'string' || !isStringArray(list.files)) {
            return undefined;
        }
        if (ids.has(list.id) || names.has(list.name.toLowerCase())) {
            continue;
        }
        ids.add(list.id);
        names.add(list.name.toLowerCase());
        const files = list.files.filter(file => {
            if (assigned.has(file)) {
                return false;
            }
            assigned.add(file);
            return true;
        });
        const result: { -readonly [K in keyof GitChangelist]: GitChangelist[K] } = { id: list.id, name: list.name, files };
        if (typeof list.comment === 'string' && list.comment) {
            result.comment = list.comment;
        }
        lists.push(result);
    }
    if (lists.length === 0) {
        return undefined;
    }
    const activeId = typeof raw.activeId === 'string' && ids.has(raw.activeId) ? raw.activeId : lists[0].id;
    const history = isStringArray(raw.messageHistory) ? raw.messageHistory.slice(0, MESSAGE_HISTORY_LIMIT) : [];
    return { version: 1, lists, activeId, messageHistory: history };
}

export function getChangelist(data: GitChangelistsData, id: string): GitChangelist | undefined {
    return data.lists.find(list => list.id === id);
}

export function activeChangelist(data: GitChangelistsData): GitChangelist {
    return getChangelist(data, data.activeId) ?? data.lists[0];
}

/** The id of the list a file belongs to: the list naming it, else the active list. */
export function changelistOf(data: GitChangelistsData, file: string): string {
    for (const list of data.lists) {
        if (list.files.includes(file)) {
            return list.id;
        }
    }
    return data.activeId;
}

/** Groups files by list id (every list present, possibly empty), in the lists' order. */
export function partitionFiles(data: GitChangelistsData, files: readonly string[]): Map<string, string[]> {
    const owner = new Map<string, string>();
    for (const list of data.lists) {
        for (const file of list.files) {
            owner.set(file, list.id);
        }
    }
    const result = new Map<string, string[]>(data.lists.map(list => [list.id, []]));
    for (const file of files) {
        result.get(owner.get(file) ?? data.activeId)?.push(file);
    }
    return result;
}

/** Moves files to a list (removing them from any other list). */
export function moveFiles(data: GitChangelistsData, files: readonly string[], targetId: string): GitChangelistsData {
    if (!getChangelist(data, targetId) || files.length === 0) {
        return data;
    }
    const moving = new Set(files);
    return {
        ...data,
        lists: data.lists.map(list => {
            const kept = list.files.filter(file => !moving.has(file));
            return list.id === targetId ? { ...list, files: [...kept, ...files.filter((f, i) => files.indexOf(f) === i)] } : (kept.length === list.files.length ? list : { ...list, files: kept });
        })
    };
}

/** Assigning is moving: kept as an alias for readability at call sites. */
export const assignFiles = moveFiles;

function nameTaken(data: GitChangelistsData, name: string, exceptId?: string): boolean {
    const lower = name.trim().toLowerCase();
    return data.lists.some(list => list.id !== exceptId && list.name.toLowerCase() === lower);
}

function newId(data: GitChangelistsData): string {
    let index = data.lists.length;
    while (data.lists.some(list => list.id === `list-${index}`)) {
        index++;
    }
    return `list-${index}`;
}

/**
 * Creates a list; returns the new data and the list's id (an existing list's id when the name is taken).
 */
export function createChangelist(data: GitChangelistsData, name: string, options: { readonly comment?: string; readonly setActive?: boolean; readonly id?: string } = {}): { data: GitChangelistsData; id: string } {
    const trimmed = name.trim();
    const existing = data.lists.find(list => list.name.toLowerCase() === trimmed.toLowerCase());
    if (existing || !trimmed) {
        return { data, id: existing?.id ?? data.activeId };
    }
    const id = options.id && !getChangelist(data, options.id) ? options.id : newId(data);
    const list: GitChangelist = options.comment ? { id, name: trimmed, comment: options.comment, files: [] } : { id, name: trimmed, files: [] };
    return { data: { ...data, lists: [...data.lists, list], activeId: options.setActive ? id : data.activeId }, id };
}

export function renameChangelist(data: GitChangelistsData, id: string, name: string, comment?: string): GitChangelistsData {
    const trimmed = name.trim();
    if (!getChangelist(data, id) || !trimmed || nameTaken(data, trimmed, id)) {
        return data;
    }
    return {
        ...data,
        lists: data.lists.map(list => {
            if (list.id !== id) {
                return list;
            }
            const renamed: { -readonly [K in keyof GitChangelist]: GitChangelist[K] } = { id: list.id, name: trimmed, files: list.files };
            const nextComment = comment !== undefined ? comment : list.comment;
            if (nextComment) {
                renamed.comment = nextComment;
            }
            return renamed;
        })
    };
}

/**
 * Deletes a list; its files become unassigned (so they show in the active list). Deleting the active list
 * activates the default list (or the first remaining one). The last list cannot be deleted.
 */
export function deleteChangelist(data: GitChangelistsData, id: string): GitChangelistsData {
    if (!getChangelist(data, id) || data.lists.length <= 1) {
        return data;
    }
    const lists = data.lists.filter(list => list.id !== id);
    let activeId = data.activeId;
    if (activeId === id) {
        activeId = lists.find(list => list.id === DEFAULT_CHANGELIST_ID)?.id ?? lists[0].id;
    }
    return { ...data, lists, activeId };
}

export function setActiveChangelist(data: GitChangelistsData, id: string): GitChangelistsData {
    return getChangelist(data, id) && data.activeId !== id ? { ...data, activeId: id } : data;
}

/** Adds a commit message to the history (most recent first, no duplicates, at most 20). */
export function pushMessageHistory(data: GitChangelistsData, message: string): GitChangelistsData {
    const trimmed = message.trim();
    if (!trimmed) {
        return data;
    }
    const history = [trimmed, ...data.messageHistory.filter(m => m !== trimmed)].slice(0, MESSAGE_HISTORY_LIMIT);
    return { ...data, messageHistory: history };
}

/** Forgets assignments of files that are no longer changed (keeps the stored file small). */
export function pruneFiles(data: GitChangelistsData, isChanged: (file: string) => boolean): GitChangelistsData {
    let changed = false;
    const lists = data.lists.map(list => {
        const files = list.files.filter(isChanged);
        if (files.length === list.files.length) {
            return list;
        }
        changed = true;
        return { ...list, files };
    });
    return changed ? { ...data, lists } : data;
}
