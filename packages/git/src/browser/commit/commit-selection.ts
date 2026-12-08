import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { CommitSelection } from '../git-frontend-api.js';
import { ChangelistService } from './changelist-service.js';
import { CommitSelectionModel, FileInclusion, HunkResolution } from './commit-selection-model.js';
import { UNVERSIONED_LIST_ID } from './commit-tree.js';

/**
 * CommitSelection of the frontend API: files of the active changelist are included when they first appear,
 * other lists' files and unversioned files are not; per-hunk choices come from the diff editor.
 */
@injectable()
export class CommitSelectionImpl implements CommitSelection {

    @inject(ChangelistService) protected readonly changelists!: ChangelistService;

    protected readonly model = new CommitSelectionModel();
    protected readonly onDidChangeEmitter = new Emitter<{ readonly file?: string }>();
    readonly onDidChange: Event<{ readonly file?: string }> = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        this.changelists.onDidChange(() => this.sync());
        this.sync();
    }

    /** Re-reads the changed files; new ones get their default. */
    sync(): void {
        if (!this.changelists.isLoaded) {
            return;
        }
        const activeId = this.changelists.data.activeId;
        const changed = this.model.sync(this.changelists.files.map(file => ({
            path: file.path,
            defaultIncluded: file.listId === activeId && file.listId !== UNVERSIONED_LIST_ID,
            signature: `${file.kind}:${file.xy}`
        })));
        if (changed.length === 1) {
            this.onDidChangeEmitter.fire({ file: changed[0] });
        } else if (changed.length > 1) {
            this.onDidChangeEmitter.fire({});
        }
    }

    isIncluded(file: string): boolean {
        return this.model.isIncluded(file);
    }

    inclusion(file: string): FileInclusion {
        return this.model.inclusion(file);
    }

    setIncluded(file: string, included: boolean): void {
        if (this.model.setIncluded(file, included)) {
            this.onDidChangeEmitter.fire({ file });
        }
    }

    /** Sets many files at once with one event (group checkboxes). */
    setIncludedAll(files: readonly string[], included: boolean): void {
        let changed = false;
        for (const file of files) {
            changed = this.model.setIncluded(file, included) || changed;
        }
        if (changed) {
            this.onDidChangeEmitter.fire(files.length === 1 ? { file: files[0] } : {});
        }
    }

    isHunkIncluded(file: string, hunkId: string): boolean {
        return this.model.isHunkIncluded(file, hunkId);
    }

    setHunkIncluded(file: string, hunkId: string, included: boolean): void {
        if (this.model.setHunkIncluded(file, hunkId, included)) {
            this.onDidChangeEmitter.fire({ file });
        }
    }

    resolveHunks(file: string, hunkIds: readonly string[]): HunkResolution {
        return this.model.resolveHunks(file, hunkIds);
    }
}
