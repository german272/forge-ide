import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import type { UpdateClient, UpdateState } from '../common/update-protocol.js';

/** Receives the updater's state pushes from Electron main for this view. */
@injectable()
export class UpdateClientImpl implements UpdateClient {

    protected readonly onStateChangedEmitter = new Emitter<UpdateState>();
    readonly onDidChangeState: Event<UpdateState> = this.onStateChangedEmitter.event;

    onStateChanged(state: UpdateState): void {
        this.onStateChangedEmitter.fire(state);
    }
}
