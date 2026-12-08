import { inject, injectable } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { Emitter } from '@theia/core/lib/common/event';
import URI from '@theia/core/lib/common/uri';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model';
import { MonacoWorkspace } from '@theia/monaco/lib/browser/monaco-workspace';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { isUnderRoot } from '../common/history-model.js';
import { LocalHistoryEvents, LocalHistoryServerProvider } from './local-history-api.js';

/** Saves of the same file closer than this make one snapshot. */
export const SAVE_SNAPSHOT_DELAY_MS = 200;

/** A save waits at most this long for the pre-edit snapshot of its document (the backend reads the file from disk). */
export const PRE_EDIT_SNAPSHOT_WAIT_MS = 2000;

/**
 * Tells the backend which files to snapshot (it reads them from disk):
 * - after every save of a `file:` document (debounced per file);
 * - before the first edit of a document in this session, so the content before the edits is kept too. The backend
 *   reads that content from disk, so the document's first save waits (bounded) until it has been read: a quick
 *   edit + save must not overwrite the file before then.
 * Only files of the open project; the listeners do a Set lookup per change and nothing else.
 */
@injectable()
export class LocalHistorySaveTracker implements FrontendApplicationContribution, LocalHistoryEvents {

    @inject(MonacoWorkspace) protected readonly workspace!: MonacoWorkspace;
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(LocalHistoryServerProvider) protected readonly server!: LocalHistoryServerProvider;

    protected readonly onDidSnapshotEmitter = new Emitter<string>();
    readonly onDidSnapshot = this.onDidSnapshotEmitter.event;

    protected readonly pending = new Map<string, ReturnType<typeof setTimeout>>();
    /** Documents (URI strings) whose pre-edit content was already sent. */
    protected readonly editedDocuments = new Set<string>();
    /** Pre-edit snapshots in flight, by document URI; saves of the document wait for them. */
    protected readonly preEditSnapshots = new Map<string, Promise<void>>();

    onStart(): void {
        this.workspace.onDidSaveTextDocument(model => this.handleSave(model));
        this.workspace.onDidChangeTextDocument(event => this.handleChange(event.model));
    }

    onStop(): void {
        for (const timer of this.pending.values()) {
            clearTimeout(timer);
        }
        this.pending.clear();
    }

    /** Snapshot now (the files as they are on disk), e.g. before a revert. */
    async snapshot(paths: string[], label?: string): Promise<void> {
        try {
            await this.server().snapshot(paths, label);
            for (const path of paths) {
                this.onDidSnapshotEmitter.fire(path);
            }
        } catch (error) {
            console.warn('Forge Local History: snapshot failed', error);
        }
    }

    protected handleSave(model: MonacoEditorModel): void {
        const path = this.trackedPath(model.uri);
        if (!path) {
            return;
        }
        this.editedDocuments.add(model.uri);
        const previous = this.pending.get(path);
        if (previous) {
            clearTimeout(previous);
        }
        this.pending.set(path, setTimeout(() => {
            this.pending.delete(path);
            this.snapshot([path]);
        }, SAVE_SNAPSHOT_DELAY_MS));
    }

    protected handleChange(model: MonacoEditorModel): void {
        if (this.editedDocuments.has(model.uri) || !model.dirty) {
            return;
        }
        this.editedDocuments.add(model.uri);
        const path = this.trackedPath(model.uri);
        if (!path) {
            return;
        }
        const uri = model.uri;
        const snapshot = this.snapshot([path]).finally(() => {
            if (this.preEditSnapshots.get(uri) === snapshot) {
                this.preEditSnapshots.delete(uri);
            }
        });
        this.preEditSnapshots.set(uri, snapshot);
        const registration = model.onModelWillSaveModel(() => this.waitForPreEditSnapshot(uri));
        snapshot.finally(() => registration.dispose());
    }

    /** Resolves when the pre-edit snapshot of `uri` is stored, or after PRE_EDIT_SNAPSHOT_WAIT_MS. Never rejects. */
    protected waitForPreEditSnapshot(uri: string): Promise<void> {
        const snapshot = this.preEditSnapshots.get(uri);
        if (!snapshot) {
            return Promise.resolve();
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>(resolve => {
            timer = setTimeout(resolve, PRE_EDIT_SNAPSHOT_WAIT_MS);
        });
        return Promise.race([snapshot, timeout]).finally(() => clearTimeout(timer));
    }

    protected trackedPath(uriString: string): string | undefined {
        if (!uriString.startsWith('file:')) {
            return undefined;
        }
        const path = new URI(uriString).path.fsPath();
        const roots = this.workspaceService.tryGetRoots();
        return roots.length === 0 || roots.some(root => isUnderRoot(path, root.resource.path.fsPath())) ? path : undefined;
    }
}
