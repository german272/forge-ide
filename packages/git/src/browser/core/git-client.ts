import { inject, injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type {
    GitAskpassRequest, GitClient, GitConsoleEntry, GitConsoleUpdate, GitFetchInfo, GitRepository, GitStatus
} from '../../common/git-protocol.js';
import type { GitClientEvents } from '../git-frontend-api.js';

export interface RepositoriesChange {
    readonly projectRoot: string;
    readonly repositories: readonly GitRepository[];
}

/** Receives GitServer events for this frontend and re-fires them as Theia events. */
@injectable()
export class GitClientImpl implements GitClient {

    protected readonly onRepositoriesEmitter = new Emitter<RepositoriesChange>();
    readonly onRepositories: Event<RepositoriesChange> = this.onRepositoriesEmitter.event;
    protected readonly onStatusEmitter = new Emitter<GitStatus>();
    readonly onStatus: Event<GitStatus> = this.onStatusEmitter.event;
    protected readonly onFetchInfoEmitter = new Emitter<GitFetchInfo>();
    readonly onFetchInfo: Event<GitFetchInfo> = this.onFetchInfoEmitter.event;
    protected readonly onRefsEmitter = new Emitter<string>();
    readonly onRefs: Event<string> = this.onRefsEmitter.event;

    // GitClient's own method names are taken by the RPC callbacks: these events are re-exposed by GitClientEventsImpl.
    readonly consoleEntryEmitter = new Emitter<GitConsoleEntry>();
    readonly consoleUpdateEmitter = new Emitter<GitConsoleUpdate>();
    readonly askpassEmitter = new Emitter<GitAskpassRequest>();

    onDidChangeRepositories(projectRoot: string, repositories: readonly GitRepository[]): void {
        this.onRepositoriesEmitter.fire({ projectRoot, repositories });
    }

    onDidChangeStatus(status: GitStatus): void {
        this.onStatusEmitter.fire(status);
    }

    onDidChangeFetchInfo(info: GitFetchInfo): void {
        this.onFetchInfoEmitter.fire(info);
    }

    onDidChangeRefs(repo: string): void {
        this.onRefsEmitter.fire(repo);
    }

    onConsoleEntry(entry: GitConsoleEntry): void {
        this.consoleEntryEmitter.fire(entry);
    }

    onConsoleUpdate(update: GitConsoleUpdate): void {
        this.consoleUpdateEmitter.fire(update);
    }

    onAskpass(request: GitAskpassRequest): void {
        this.askpassEmitter.fire(request);
    }
}

/** GitClientEvents of the frontend API (console and askpass events for the branches module). */
@injectable()
export class GitClientEventsImpl implements GitClientEvents {

    @inject(GitClientImpl) protected readonly client!: GitClientImpl;

    get onConsoleEntry(): Event<GitConsoleEntry> {
        return this.client.consoleEntryEmitter.event;
    }

    get onConsoleUpdate(): Event<GitConsoleUpdate> {
        return this.client.consoleUpdateEmitter.event;
    }

    get onAskpass(): Event<GitAskpassRequest> {
        return this.client.askpassEmitter.event;
    }
}
