import type { RpcServer } from '@theia/core/lib/common/messaging/proxy-factory';

/** «Clone repository» from Recent Projects: `git clone --progress` runs in the backend. */
export const FORGE_CLONE_PATH = '/services/forge-clone';

export interface CloneRequest {
    /** Repository URL (https, ssh, file, local path). */
    readonly url: string;
    /** Absolute folder the repository is cloned into (created by git; must not exist or be empty). */
    readonly destination: string;
}

export interface CloneProgress {
    /** Id returned by clone(). */
    readonly cloneId: number;
    /** Last progress line of git (e.g. `Receiving objects:  42% (420/1000)`). */
    readonly message: string;
    /** 0…100 when git reports a percentage. */
    readonly percent?: number;
}

export const CloneServer = Symbol('CloneServer');
export interface CloneServer extends RpcServer<CloneClient> {
    /** Suggested destination: `<parentDir>/<repository name>` (no fs access needed by the frontend). */
    suggestDestination(url: string, parentDir: string): Promise<string>;
    /** Starts the clone; resolves with its id right away. The result arrives through CloneClient.onDidFinish. */
    clone(request: CloneRequest): Promise<number>;
    cancel(cloneId: number): Promise<void>;
}

export const CloneClient = Symbol('CloneClient');
export interface CloneClient {
    onProgress(progress: CloneProgress): void;
    /** `error` is git's last stderr lines when it failed or was cancelled. */
    onDidFinish(cloneId: number, destination: string, error?: string): void;
}
