import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Emitter, Event } from '@theia/core/lib/common/event';
import URI from '@theia/core/lib/common/uri';
import { GitFileStatus, GitStatusIndex } from '@forge/tree/lib/common/git-status';
import type { GitStatusSource } from '@forge/tree/lib/browser/git-status-source';
import { GitRepositoriesImpl } from './git-repositories.js';
import { trimSlash } from './git-paths.js';
import { projectTreeEntries } from './tree-status-mapping.js';

interface TrackedRoot {
    readonly uri: URI;
    readonly fsPath: string;
    users: number;
    /** Built lazily on the first lookup after a change. */
    index: GitStatusIndex | undefined;
}

/**
 * Tree file colours from GitService (stage 5 replacement of the tree's own `git status` runner, bound with
 * `rebind(GitStatusSource)`). Paths are relative to the tracked root (the project root).
 */
@injectable()
export class GitTreeStatusSource implements GitStatusSource {

    @inject(GitRepositoriesImpl) protected readonly repositories!: GitRepositoriesImpl;

    protected readonly roots = new Map<string, TrackedRoot>();
    protected readonly onDidChangeEmitter = new Emitter<URI>();
    readonly onDidChange: Event<URI> = this.onDidChangeEmitter.event;

    @postConstruct()
    protected init(): void {
        const invalidate = () => {
            for (const tracked of this.roots.values()) {
                tracked.index = undefined;
                this.onDidChangeEmitter.fire(tracked.uri);
            }
        };
        this.repositories.onDidChangeStatus(invalidate);
        this.repositories.onDidChangeRepositories(invalidate);
    }

    track(root: URI): Disposable {
        const key = root.toString();
        let tracked = this.roots.get(key);
        if (!tracked) {
            tracked = { uri: root, fsPath: trimSlash(root.path.fsPath()), users: 0, index: undefined };
            this.roots.set(key, tracked);
        }
        tracked.users++;
        const entry = tracked;
        return Disposable.create(() => {
            entry.users--;
            if (entry.users <= 0 && this.roots.get(key) === entry) {
                this.roots.delete(key);
            }
        });
    }

    getStatus(root: URI, path: string): GitFileStatus | undefined {
        const tracked = this.roots.get(root.toString());
        if (!tracked) {
            return undefined;
        }
        if (!tracked.index) {
            const entries = projectTreeEntries(tracked.fsPath, this.repositories.repositories.map(repository => ({
                root: repository.root,
                status: this.repositories.getStatus(repository.root)
            })));
            tracked.index = entries.length > 0 ? new GitStatusIndex(entries) : GitStatusIndex.EMPTY;
        }
        return tracked.index.get(path);
    }
}
