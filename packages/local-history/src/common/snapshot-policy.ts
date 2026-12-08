/** What Local History keeps and for how long (spec: 7 days, 500 MB). */
export const LocalHistoryLimits = {
    /** Revisions older than this are dropped. */
    MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000,
    /** Above this many bytes of stored blobs the oldest revisions are dropped. */
    MAX_TOTAL_BYTES: 500 * 1024 * 1024,
    /** Larger files are not snapshotted. */
    MAX_FILE_BYTES: 10 * 1024 * 1024,
    /** Larger binary files are not snapshotted. */
    MAX_BINARY_BYTES: 1024 * 1024,
    /** Bytes inspected for a NUL byte to tell binary content from text. */
    BINARY_SNIFF_BYTES: 8000,
    /** Cleanup: first run after start, then this often. */
    CLEANUP_FIRST_DELAY_MS: 60 * 1000,
    CLEANUP_INTERVAL_MS: 60 * 60 * 1000,
    /** Parallel file reads of one snapshot. */
    SNAPSHOT_CONCURRENCY: 8,
    /** An unreferenced blob younger than this survives cleanup (its journal line may be on its way). */
    ORPHAN_BLOB_GRACE_MS: 10 * 60 * 1000
} as const;

/** Folders whose files never get a history. */
const IGNORED_SEGMENTS: ReadonlySet<string> = new Set(['.git', 'node_modules']);

/** Files inside `.git/` or `node_modules/` (or inside `storeDir`, the history itself) are not snapshotted. */
export function isIgnoredPath(path: string, storeDir?: string): boolean {
    if (!path.startsWith('/')) {
        return true;
    }
    if (storeDir && (path === storeDir || path.startsWith(storeDir.endsWith('/') ? storeDir : storeDir + '/'))) {
        return true;
    }
    return path.split('/').some(segment => IGNORED_SEGMENTS.has(segment));
}

/** Content with a NUL byte in its first bytes is binary (the heuristic of git and VS Code). */
export function looksBinary(bytes: Uint8Array, sniffBytes: number = LocalHistoryLimits.BINARY_SNIFF_BYTES): boolean {
    const end = Math.min(bytes.length, sniffBytes);
    for (let i = 0; i < end; i++) {
        if (bytes[i] === 0) {
            return true;
        }
    }
    return false;
}

export interface SizeLimits {
    readonly maxFileBytes: number;
    readonly maxBinaryBytes: number;
}

/** Whether a file of `size` bytes is small enough to keep (binaries have the lower cap). */
export function withinSizeLimit(size: number, binary: boolean, limits: SizeLimits): boolean {
    return size <= (binary ? Math.min(limits.maxBinaryBytes, limits.maxFileBytes) : limits.maxFileBytes);
}
