import { inject, injectable } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import URI from '@theia/core/lib/common/uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { GitFileStatus, GitStatusIndex } from '../common/git-status.js';
import { ForgeTreeServer } from '../common/tree-protocol.js';

/**
 * Where the tree gets file colours from. Stage 2 binds {@link BackendGitStatusSource}; stage 5
 * rebinds this symbol to an adapter of the real GitService (`rebind(GitStatusSource)`).
 */
export const GitStatusSource = Symbol('GitStatusSource');
export interface GitStatusSource {
    /** Fires when statuses of a tracked root may have changed. */
    readonly onDidChange: Event<URI>;
    /** Starts tracking a project root; the first statuses arrive asynchronously. */
    track(root: URI): Disposable;
    /** Status of a path relative to a tracked root. */
    getStatus(root: URI, path: string): GitFileStatus | undefined;
}

/** Debounce after file events before asking git again (budget: status update ≤ 300 ms after save). */
const REFRESH_DEBOUNCE_MS = 150;
/** First run waits for the first paint of the window to be over. */
const INITIAL_DELAY_MS = 300;

interface TrackedRoot {
    readonly root: URI;
    readonly fsPath: string;
    index: GitStatusIndex;
    timer: ReturnType<typeof setTimeout> | undefined;
    users: number;
    generation: number;
}

/**
 * Stage 2 implementation: `git status --porcelain=v2` runs in the backend (ForgeTreeServer),
 * re-run with a debounce on file events under the root (including `.git/index` changes from
 * commits and checkouts in a terminal).
 */
@injectable()
export class BackendGitStatusSource implements GitStatusSource {

    @inject(ForgeTreeServer) protected readonly server!: ForgeTreeServer;
    @inject(FileService) protected readonly fileService!: FileService;

    protected readonly roots = new Map<string, TrackedRoot>();
    protected readonly onDidChangeEmitter = new Emitter<URI>();
    readonly onDidChange: Event<URI> = this.onDidChangeEmitter.event;
    protected fileListener: Disposable | undefined;

    track(root: URI): Disposable {
        const key = root.toString();
        let tracked = this.roots.get(key);
        if (!tracked) {
            tracked = { root, fsPath: root.path.fsPath(), index: GitStatusIndex.EMPTY, timer: undefined, users: 0, generation: 0 };
            this.roots.set(key, tracked);
            this.schedule(tracked, INITIAL_DELAY_MS);
        }
        tracked.users++;
        this.ensureListening();
        const entry = tracked;
        return Disposable.create(() => {
            entry.users--;
            if (entry.users <= 0) {
                if (entry.timer) {
                    clearTimeout(entry.timer);
                }
                this.roots.delete(key);
                if (this.roots.size === 0) {
                    this.fileListener?.dispose();
                    this.fileListener = undefined;
                }
            }
        });
    }

    getStatus(root: URI, path: string): GitFileStatus | undefined {
        return this.roots.get(root.toString())?.index.get(path);
    }

    protected ensureListening(): void {
        if (this.fileListener) {
            return;
        }
        const listeners = new DisposableCollection();
        listeners.push(this.fileService.onDidFilesChange(event => {
            for (const tracked of this.roots.values()) {
                if (event.changes.some(change => tracked.root.isEqualOrParent(change.resource))) {
                    this.schedule(tracked, REFRESH_DEBOUNCE_MS);
                }
            }
        }));
        this.fileListener = listeners;
    }

    protected schedule(tracked: TrackedRoot, delay: number): void {
        if (tracked.timer) {
            clearTimeout(tracked.timer);
        }
        tracked.timer = setTimeout(() => {
            tracked.timer = undefined;
            this.refresh(tracked).catch(error => console.warn('Forge tree: git status failed', error));
        }, delay);
    }

    protected async refresh(tracked: TrackedRoot): Promise<void> {
        const generation = ++tracked.generation;
        const snapshot = await this.server.gitStatus(tracked.fsPath);
        if (generation !== tracked.generation || this.roots.get(tracked.root.toString()) !== tracked) {
            return;
        }
        const next = new GitStatusIndex(snapshot.entries);
        if (next.isEmpty && tracked.index.isEmpty) {
            return;
        }
        tracked.index = next;
        this.onDidChangeEmitter.fire(tracked.root);
    }
}
