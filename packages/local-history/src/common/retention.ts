/** One revision as the cleanup sees it. */
export interface RetentionEntry {
    readonly time: number;
    /** Blob name; undefined for a record without content (a project label). */
    readonly blob?: string;
}

export interface RetentionOptions {
    readonly now: number;
    readonly maxAgeMs: number;
    readonly maxTotalBytes: number;
    /** Bytes a blob takes on disk; unknown blobs count as 0. */
    readonly blobBytes: (blob: string) => number;
}

export interface RetentionResult {
    /** Indexes (into the input) of the entries to keep. */
    readonly kept: ReadonlySet<number>;
    /** Blobs referenced by kept entries. */
    readonly liveBlobs: ReadonlySet<string>;
    /** Bytes of the live blobs. */
    readonly totalBytes: number;
}

/**
 * Local History retention: drop entries older than `maxAgeMs`; while the blobs the rest reference take
 * more than `maxTotalBytes`, drop the oldest entries (a blob is freed when its last entry goes).
 */
export function selectRetained(entries: readonly RetentionEntry[], options: RetentionOptions): RetentionResult {
    const cutoff = options.now - options.maxAgeMs;
    const order = entries.map((_, index) => index).filter(index => entries[index].time >= cutoff);
    order.sort((a, b) => entries[a].time - entries[b].time || a - b);
    const references = new Map<string, number>();
    let total = 0;
    for (const index of order) {
        const blob = entries[index].blob;
        if (blob === undefined) {
            continue;
        }
        const count = references.get(blob) ?? 0;
        if (count === 0) {
            total += options.blobBytes(blob);
        }
        references.set(blob, count + 1);
    }
    const kept = new Set(order);
    for (const index of order) {
        if (total <= options.maxTotalBytes) {
            break;
        }
        kept.delete(index);
        const blob = entries[index].blob;
        if (blob === undefined) {
            continue;
        }
        const count = (references.get(blob) ?? 1) - 1;
        if (count <= 0) {
            references.delete(blob);
            total -= options.blobBytes(blob);
        } else {
            references.set(blob, count);
        }
    }
    return { kept, liveBlobs: new Set(references.keys()), totalBytes: total };
}
