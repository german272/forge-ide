import type { RpcProxy } from '@theia/core/lib/common/messaging/proxy-factory';
import type { UpdateClient, UpdateServer, UpdateSettings, UpdateState } from '../common/update-protocol.js';
import type { ForgeUpdaterMain } from './forge-updater-main.js';

/** The main-process end of one project view's RPC connection; everything goes to the shared updater. */
export class UpdateConnection implements UpdateServer {

    constructor(protected readonly updater: ForgeUpdaterMain, protected readonly client: RpcProxy<UpdateClient>) {
        updater.addClient(client);
        client.onDidCloseConnection(() => updater.removeClient(client));
    }

    async getState(): Promise<UpdateState> {
        return (await this.updater.core()).state;
    }

    async getCurrentVersion(): Promise<string> {
        return (await this.updater.core()).options.currentVersion;
    }

    async check(userInitiated: boolean): Promise<UpdateState> {
        return (await this.updater.core()).check(userInitiated);
    }

    async download(): Promise<UpdateState> {
        return (await this.updater.core()).download();
    }

    async restartAndInstall(): Promise<void> {
        await (await this.updater.core()).restartAndInstall();
    }

    configure(settings: UpdateSettings): Promise<void> {
        return this.updater.configure(settings);
    }

    dispose(): void {
        this.updater.removeClient(this.client);
    }
}
