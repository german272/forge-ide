import type { GitChangelistsData } from '../../common/git-protocol.js';
import { createChangelistsData, moveFiles, setActiveChangelist, validateChangelists } from '../../common/changelists.js';

/**
 * Frontend additions to the pure changelist model of src/common/changelists.ts (which stays the single
 * source of the operations): repairing loaded data, a lookup index, activation that keeps implicit files
 * in place, unique names.
 */

/** Stored / received data, repaired; a fresh default when it is missing or invalid. */
export function normalizeChangelists(value: unknown): GitChangelistsData {
    return validateChangelists(value) ?? createChangelistsData();
}

/** Absolute path → id of the list it is explicitly assigned to. */
export function assignmentIndex(data: GitChangelistsData): Map<string, string> {
    const index = new Map<string, string>();
    for (const list of data.lists) {
        for (const file of list.files) {
            if (!index.has(file)) {
                index.set(file, list.id);
            }
        }
    }
    return index;
}

/**
 * Makes a list active. Changes that were in the old active list only implicitly (no list names them) are
 * pinned to it first, so they do not jump to the new active list.
 */
export function activateChangelist(data: GitChangelistsData, id: string, unassignedChanges: readonly string[]): GitChangelistsData {
    if (id === data.activeId || !data.lists.some(list => list.id === id)) {
        return data;
    }
    const pinned = unassignedChanges.length > 0 ? moveFiles(data, unassignedChanges, data.activeId) : data;
    return setActiveChangelist(pinned, id);
}

/** A name no list uses (case-insensitive): "Name", "Name (2)", … */
export function uniqueListName(data: GitChangelistsData, base: string): string {
    const names = new Set(data.lists.map(list => list.name.toLowerCase()));
    if (!names.has(base.toLowerCase())) {
        return base;
    }
    for (let index = 2; ; index++) {
        const candidate = `${base} (${index})`;
        if (!names.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
}

export function isListNameTaken(data: GitChangelistsData, name: string, exceptId?: string): boolean {
    const lower = name.trim().toLowerCase();
    return data.lists.some(list => list.id !== exceptId && list.name.toLowerCase() === lower);
}
