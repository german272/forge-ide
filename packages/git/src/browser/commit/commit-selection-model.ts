/**
 * What goes into the next commit, per file and per hunk (pure logic behind CommitSelectionImpl).
 * Keys are absolute file paths; hunk ids are GitHunk.id of `git diff -U0 HEAD -- file`.
 */

export type FileInclusion = 'all' | 'none' | 'partial';

interface FileState {
    included: boolean;
    /** Hunks left out of an included file. */
    readonly excluded: Set<string>;
    /** When set, only these hunks are included (a hunk of an excluded file was ticked). */
    only: Set<string> | undefined;
    /** Signature of the change the state was made for (kind + xy): a different change resets hunk choices. */
    signature: string;
}

/** A changed file the selection knows about. */
export interface SelectableFile {
    readonly path: string;
    /** Included by default when it first appears (it is in the active changelist and versioned). */
    readonly defaultIncluded: boolean;
    /** Identity of the change; when it differs from the last sync, per-hunk choices are dropped. */
    readonly signature: string;
}

/** The hunks of a file to commit: everything, nothing, or only these ids. */
export type HunkResolution = 'all' | 'none' | readonly string[];

export class CommitSelectionModel {

    protected readonly files = new Map<string, FileState>();

    /** Known files (the ones the last sync reported). */
    get paths(): IterableIterator<string> {
        return this.files.keys();
    }

    has(file: string): boolean {
        return this.files.has(file);
    }

    /**
     * Brings the model in line with the current changes: new files get their default, files whose change
     * disappeared are forgotten, files whose change changed keep the file checkbox but lose hunk choices.
     * Returns the files whose inclusion changed.
     */
    sync(current: readonly SelectableFile[]): string[] {
        const changed: string[] = [];
        const seen = new Set<string>();
        for (const file of current) {
            seen.add(file.path);
            const state = this.files.get(file.path);
            if (!state) {
                this.files.set(file.path, { included: file.defaultIncluded, excluded: new Set(), only: undefined, signature: file.signature });
                changed.push(file.path);
                continue;
            }
            if (state.signature !== file.signature) {
                const before = this.inclusion(file.path);
                state.signature = file.signature;
                state.excluded.clear();
                if (state.only) {
                    state.only = undefined;
                    state.included = true;
                }
                if (this.inclusion(file.path) !== before) {
                    changed.push(file.path);
                }
            }
        }
        for (const path of Array.from(this.files.keys())) {
            if (!seen.has(path)) {
                this.files.delete(path);
                changed.push(path);
            }
        }
        return changed;
    }

    inclusion(file: string): FileInclusion {
        const state = this.files.get(file);
        if (!state || !state.included) {
            return 'none';
        }
        if (state.only) {
            return state.only.size > 0 ? 'partial' : 'none';
        }
        return state.excluded.size > 0 ? 'partial' : 'all';
    }

    isIncluded(file: string): boolean {
        return this.inclusion(file) !== 'none';
    }

    /** Ticks / unticks the whole file (resets hunk choices). Returns whether anything changed. */
    setIncluded(file: string, included: boolean): boolean {
        const state = this.files.get(file);
        if (!state) {
            return false;
        }
        const before = this.inclusion(file);
        state.included = included;
        state.excluded.clear();
        state.only = undefined;
        return this.inclusion(file) !== before || before === 'partial';
    }

    isHunkIncluded(file: string, hunkId: string): boolean {
        const state = this.files.get(file);
        if (!state || !state.included) {
            return false;
        }
        return state.only ? state.only.has(hunkId) : !state.excluded.has(hunkId);
    }

    /** Including a hunk of an excluded file includes the file with only that hunk. */
    setHunkIncluded(file: string, hunkId: string, included: boolean): boolean {
        const state = this.files.get(file);
        if (!state || this.isHunkIncluded(file, hunkId) === included) {
            return false;
        }
        if (included) {
            if (!state.included) {
                state.included = true;
                state.excluded.clear();
                state.only = new Set([hunkId]);
            } else if (state.only) {
                state.only.add(hunkId);
            } else {
                state.excluded.delete(hunkId);
            }
        } else if (state.only) {
            state.only.delete(hunkId);
            if (state.only.size === 0) {
                state.only = undefined;
                state.included = false;
            }
        } else {
            state.excluded.add(hunkId);
        }
        return true;
    }

    /**
     * Normalizes the choice against the file's current hunks: all of them included → 'all' (commit the whole
     * file), none → 'none', else the included ids. Stale ids (hunks that no longer exist) are ignored.
     */
    resolveHunks(file: string, hunkIds: readonly string[]): HunkResolution {
        const inclusion = this.inclusion(file);
        if (inclusion === 'none') {
            return 'none';
        }
        if (inclusion === 'all' || hunkIds.length === 0) {
            return 'all';
        }
        const included = hunkIds.filter(id => this.isHunkIncluded(file, id));
        if (included.length === 0) {
            return 'none';
        }
        return included.length === hunkIds.length ? 'all' : included;
    }
}
