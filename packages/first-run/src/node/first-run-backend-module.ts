import * as os from 'os';
import * as path from 'path';
import { ContainerModule } from '@theia/core/shared/inversify';
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core/lib/common/messaging';
import { FIRST_RUN_MARKER_FILE, forgeHomeDir } from '@forge/core';
import { FIRST_RUN_SERVICE_PATH, FirstRunChoice, FirstRunServer } from '../common/first-run-protocol.js';
import { FirstRunStore } from './first-run-store.js';

/** The FirstRunServer of one frontend connection (one project view): its claim dies with the connection. */
export class FirstRunSession implements FirstRunServer {

    constructor(protected readonly store: FirstRunStore) { }

    claim(): Promise<boolean> {
        return this.store.claim(this);
    }

    async complete(choice: FirstRunChoice): Promise<void> {
        await this.store.complete(choice);
    }

    getChoice(): Promise<FirstRunChoice | undefined> {
        return this.store.getChoice();
    }

    dispose(): void {
        this.store.release(this);
    }
}

/** @forge/first-run backend (stage 7): the marker `<FORGE_HOME>/first-run.json` and the dialog claim. */
export default new ContainerModule(bind => {
    bind(FirstRunStore).toDynamicValue(() =>
        new FirstRunStore(path.join(forgeHomeDir(process.env, os.homedir()), FIRST_RUN_MARKER_FILE))
    ).inSingletonScope();
    bind(ConnectionHandler).toDynamicValue(ctx =>
        new RpcConnectionHandler<object>(FIRST_RUN_SERVICE_PATH, client => {
            const session = new FirstRunSession(ctx.container.get(FirstRunStore));
            client.onDidCloseConnection(() => session.dispose());
            return session;
        })
    ).inSingletonScope();
});
