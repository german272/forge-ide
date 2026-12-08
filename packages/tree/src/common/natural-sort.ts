/**
 * WebStorm ordering of the project tree: folders first, then a case-insensitive natural sort
 * ("file2" before "file10"). Hand-written instead of Intl.Collator: sorting 10 000 names with the
 * collator costs ~100 ms, this comparison on pre-lowercased keys a few ms.
 */

function isDigit(code: number): boolean {
    return code >= 48 && code <= 57;
}

/**
 * Natural comparison of two strings that are already lowercased (or compared as-is).
 * Digit runs compare by numeric value; on equal values the shorter run (fewer leading zeros) wins.
 */
export function naturalCompareKeys(a: string, b: string): number {
    const lengthA = a.length;
    const lengthB = b.length;
    let i = 0;
    let j = 0;
    let zeroTieBreak = 0;
    while (i < lengthA && j < lengthB) {
        const codeA = a.charCodeAt(i);
        const codeB = b.charCodeAt(j);
        if (isDigit(codeA) && isDigit(codeB)) {
            // Skip leading zeros, remember the difference for a tie-break.
            let startA = i;
            let startB = j;
            while (startA < lengthA && a.charCodeAt(startA) === 48) {
                startA++;
            }
            while (startB < lengthB && b.charCodeAt(startB) === 48) {
                startB++;
            }
            let endA = startA;
            let endB = startB;
            while (endA < lengthA && isDigit(a.charCodeAt(endA))) {
                endA++;
            }
            while (endB < lengthB && isDigit(b.charCodeAt(endB))) {
                endB++;
            }
            const significantA = endA - startA;
            const significantB = endB - startB;
            if (significantA !== significantB) {
                return significantA - significantB;
            }
            for (let k = 0; k < significantA; k++) {
                const diff = a.charCodeAt(startA + k) - b.charCodeAt(startB + k);
                if (diff !== 0) {
                    return diff;
                }
            }
            if (zeroTieBreak === 0) {
                zeroTieBreak = (endA - i) - (endB - j);
            }
            i = endA;
            j = endB;
            continue;
        }
        if (codeA !== codeB) {
            return codeA - codeB;
        }
        i++;
        j++;
    }
    if (lengthA - i !== lengthB - j) {
        return (lengthA - i) - (lengthB - j);
    }
    return zeroTieBreak;
}

/** Case-insensitive natural comparison; equal names in different case are ordered by code points. */
export function compareNames(a: string, b: string): number {
    const result = naturalCompareKeys(a.toLowerCase(), b.toLowerCase());
    if (result !== 0) {
        return result;
    }
    return a < b ? -1 : a > b ? 1 : 0;
}

export interface SortableEntry {
    readonly name: string;
    readonly isDir: boolean;
}

/** Folders first, then {@link compareNames}. */
export function compareEntries(a: SortableEntry, b: SortableEntry): number {
    if (a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
    }
    return compareNames(a.name, b.name);
}

/** Sorts entries in place in tree order; lowercases every name once instead of per comparison. */
export function sortEntries<T extends SortableEntry>(entries: T[]): T[] {
    const keyed = entries.map(entry => ({ entry, key: entry.name.toLowerCase() }));
    keyed.sort((x, y) => {
        if (x.entry.isDir !== y.entry.isDir) {
            return x.entry.isDir ? -1 : 1;
        }
        const result = naturalCompareKeys(x.key, y.key);
        if (result !== 0) {
            return result;
        }
        return x.entry.name < y.entry.name ? -1 : x.entry.name > y.entry.name ? 1 : 0;
    });
    for (let index = 0; index < keyed.length; index++) {
        entries[index] = keyed[index].entry;
    }
    return entries;
}
