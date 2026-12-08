import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { CloneClient, CloneProgress } from '../common/clone-protocol.js';

export interface CloneResult {
    readonly destination: string;
    readonly error?: string;
}

/** Backend → frontend events of `git clone`. Tiny and bound eagerly; the server proxy connects on first use. */
@injectable()
export class CloneClientImpl implements CloneClient {

    protected readonly onProgressEmitter = new Emitter<CloneProgress>();
    readonly onProgressEvent: Event<CloneProgress> = this.onProgressEmitter.event;

    protected readonly waiting = new Map<number, (result: CloneResult) => void>();
    /** Results that arrived before anybody waited for them. */
    protected readonly early = new Map<number, CloneResult>();

    onProgress(progress: CloneProgress): void {
        this.onProgressEmitter.fire(progress);
    }

    onDidFinish(cloneId: number, destination: string, error?: string): void {
        const result: CloneResult = { destination, error };
        const resolve = this.waiting.get(cloneId);
        if (resolve) {
            this.waiting.delete(cloneId);
            resolve(result);
        } else {
            this.early.set(cloneId, result);
        }
    }

    /** Resolves when the clone finished (successfully or not). */
    result(cloneId: number): Promise<CloneResult> {
        const early = this.early.get(cloneId);
        if (early) {
            this.early.delete(cloneId);
            return Promise.resolve(early);
        }
        return new Promise(resolve => this.waiting.set(cloneId, resolve));
    }
}
