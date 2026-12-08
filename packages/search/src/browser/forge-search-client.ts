import { injectable } from '@theia/core/shared/inversify';
import { FileMatches, ForgeSearchClient, SearchDone } from '../common/search-protocol.js';

export interface SearchCallbacks {
    onBatch(batch: FileMatches[]): void;
    onDone(done: SearchDone): void;
}

/** Receives batches from the backend and routes them to the search that asked for them. */
@injectable()
export class ForgeSearchClientImpl implements ForgeSearchClient {

    protected nextId = 1;
    protected readonly callbacks = new Map<number, SearchCallbacks>();

    /** Reserves an id; batches for it go to `callbacks` until done or `release`. */
    register(callbacks: SearchCallbacks): number {
        const id = this.nextId++;
        this.callbacks.set(id, callbacks);
        return id;
    }

    release(searchId: number): void {
        this.callbacks.delete(searchId);
    }

    onBatch(searchId: number, batch: FileMatches[]): void {
        this.callbacks.get(searchId)?.onBatch(batch);
    }

    onDone(searchId: number, done: SearchDone): void {
        const callbacks = this.callbacks.get(searchId);
        this.callbacks.delete(searchId);
        callbacks?.onDone(done);
    }
}
