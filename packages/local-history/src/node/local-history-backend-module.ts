import { ContainerModule, inject, injectable } from '@theia/core/shared/inversify';
import { ForgeLocalHistorySnapshotter } from '@forge/core';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { LOCAL_HISTORY_PATH } from '../common/local-history-protocol.js';
import { LocalHistoryLimits } from '../common/snapshot-policy.js';
import { LocalHistoryStore } from './core/history-store.js';
import { LocalHistoryServerImpl } from './local-history-server-impl.js';

/** Retention in the background: a minute after start, then hourly; never blocks the backend. */
@injectable()
export class LocalHistoryCleanup implements BackendApplicationContribution {

    @inject(LocalHistoryStore) protected readonly store!: LocalHistoryStore;

    protected timer: ReturnType<typeof setTimeout> | undefined;

    onStart(): void {
        this.schedule(LocalHistoryLimits.CLEANUP_FIRST_DELAY_MS);
    }

    onStop(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }

    protected schedule(delay: number): void {
        this.timer = setTimeout(() => {
            this.store.cleanup()
                .catch(error => console.warn('Forge Local History: cleanup failed', error))
                .finally(() => this.schedule(LocalHistoryLimits.CLEANUP_INTERVAL_MS));
        }, delay);
        this.timer.unref?.();
    }
}

/**
 * Local History backend (stage 6): the snapshot store, its RPC service and the ForgeLocalHistorySnapshotter
 * that packages/git calls before operations that rewrite the working tree (see docs/stage6-design.md).
 */
export default new ContainerModule(bind => {
    bind(LocalHistoryStore).toDynamicValue(() => new LocalHistoryStore()).inSingletonScope();
    bind(LocalHistoryServerImpl).toSelf().inSingletonScope();
    bind(ForgeLocalHistorySnapshotter).toService(LocalHistoryServerImpl);
    bind(LocalHistoryCleanup).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(LocalHistoryCleanup);
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler(LOCAL_HISTORY_PATH, () => ctx.container.get(LocalHistoryServerImpl))
    ).inSingletonScope();
});
