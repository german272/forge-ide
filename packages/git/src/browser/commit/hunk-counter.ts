import type { GitServer } from '../../common/git-protocol.js';
import { countHunks, HunkCount, supportsPartialCommit } from './commit-request.js';
import type { CommitTreeFile } from './commit-tree.js';

/** Files whose hunks are counted for the summary line; above this the line shows files only. */
const MAX_COUNTED_FILES = 100;
const PARALLEL_REQUESTS = 4;

interface CachedHunks {
    /** The change (XY letters) the ids were computed for. */
    readonly xy: string;
    readonly ids: readonly string[];
}

/**
 * Hunk counts for «K из L хунков»: the hunk ids of included modified files, fetched lazily from the
 * backend (`getFileDiff`) and cached until the file is saved or its change (XY) differs.
 */
export class HunkCounter {

    protected readonly cache = new Map<string, CachedHunks>();
    protected readonly pending = new Set<string>();
    protected readonly queue: CommitTreeFile[] = [];
    protected running = 0;
    protected disposed = false;

    constructor(protected readonly server: () => GitServer, protected readonly onUpdate: () => void) { }

    invalidateFile(path: string): void {
        this.cache.delete(path);
    }

    dispose(): void {
        this.disposed = true;
        this.queue.length = 0;
    }

    /**
     * Counts for the included files, or undefined while some are still loading (they are requested and
     * `onUpdate` fires when they arrive) or when there are too many files to count.
     */
    count(included: readonly CommitTreeFile[], isHunkIncluded: (file: string, hunkId: string) => boolean): HunkCount | undefined {
        const counted = included.filter(file => supportsPartialCommit(file.kind));
        if (counted.length === 0 || counted.length > MAX_COUNTED_FILES) {
            return undefined;
        }
        let missing = false;
        let total = 0;
        let includedHunks = 0;
        for (const file of counted) {
            const ids = this.cache.get(file.path)?.xy === file.xy ? this.cache.get(file.path)?.ids : undefined;
            if (!ids) {
                missing = true;
                this.request(file);
                continue;
            }
            const counts = countHunks(ids, id => isHunkIncluded(file.path, id));
            total += counts.total;
            includedHunks += counts.included;
        }
        return missing ? undefined : { included: includedHunks, total };
    }

    protected request(file: CommitTreeFile): void {
        if (this.pending.has(file.path)) {
            return;
        }
        this.pending.add(file.path);
        this.queue.push(file);
        this.pump();
    }

    protected pump(): void {
        while (!this.disposed && this.running < PARALLEL_REQUESTS && this.queue.length > 0) {
            const file = this.queue.shift()!;
            this.running++;
            this.server().getFileDiff(file.repo, file.relPath).then(
                diff => this.cache.set(file.path, { xy: file.xy, ids: diff.binary ? [] : diff.hunks.map(hunk => hunk.id) }),
                error => {
                    console.warn('Forge git: could not count hunks', error);
                    this.cache.set(file.path, { xy: file.xy, ids: [] });
                }
            ).finally(() => {
                this.running--;
                this.pending.delete(file.path);
                if (!this.disposed) {
                    if (this.queue.length === 0 && this.running === 0) {
                        this.onUpdate();
                    }
                    this.pump();
                }
            });
        }
    }
}
