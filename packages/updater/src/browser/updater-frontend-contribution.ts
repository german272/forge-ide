import { inject, injectable } from '@theia/core/shared/inversify';
import { CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MenuContribution, MenuModelRegistry } from '@theia/core/lib/common/menu';
import { MessageService } from '@theia/core/lib/common/message-service';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { CommonMenus } from '@theia/core/lib/browser/common-menus';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { StatusBar } from '@theia/core/lib/browser/status-bar/status-bar';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import { ForgeUpdateCommands } from '@forge/core';
import { CHECK_AUTOMATICALLY_PREFERENCE, UpdateServer, UpdateState } from '../common/update-protocol.js';
import { UpdateClientImpl } from './update-client.js';
import type { UpdatePresenter } from './update-presenter.js';

/** Resolves the RPC proxy to main on first use (creating it opens the IPC channel). */
export const UpdateServerProvider = Symbol('UpdateServerProvider');
export type UpdateServerProvider = () => UpdateServer;

/** Commands of this package (the shared ids are in `@forge/core` ForgeUpdateCommands). */
export namespace UpdaterCommands {
    export const CHECK = { id: ForgeUpdateCommands.CHECK, label: 'Check for Updates…' };
    export const RESTART_AND_INSTALL = { id: ForgeUpdateCommands.RESTART_AND_INSTALL, label: 'Restart to Update' };
    export const DOWNLOAD = { id: 'forge.update.download', label: 'Download Update' };
}

/** Connect to main this long after the layout is up: nothing of the updater runs during startup. */
const CONNECT_DELAY_MS = 3_000;

/**
 * Eager part of the updater frontend: commands, menu items and a deferred connection to main. Everything
 * visible (status bar item, notifications) is in the lazily loaded UpdatePresenter.
 */
@injectable()
export class UpdaterFrontendContribution implements CommandContribution, MenuContribution, FrontendApplicationContribution {

    @inject(UpdateServerProvider) protected readonly serverProvider!: UpdateServerProvider;
    @inject(UpdateClientImpl) protected readonly client!: UpdateClientImpl;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(WindowService) protected readonly windowService!: WindowService;

    protected state: UpdateState = { kind: 'idle' };
    protected connected: Promise<UpdateServer> | undefined;
    protected presenter: Promise<UpdatePresenter> | undefined;
    /** While a user-initiated check runs here, pushes don't notify (the check result does). */
    protected userCheckRunning = false;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(UpdaterCommands.CHECK, {
            execute: () => this.checkForUpdates()
        });
        registry.registerCommand(UpdaterCommands.DOWNLOAD, {
            execute: async () => (await this.loadPresenter()).download(),
            isEnabled: () => this.state.kind === 'available'
        });
        registry.registerCommand(UpdaterCommands.RESTART_AND_INSTALL, {
            execute: async () => (await this.loadPresenter()).restartAndInstall(),
            isEnabled: () => this.state.kind === 'ready'
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        // Next to About (Theia keeps About in the Help menu; the macOS app menu gets it too, see ForgeUpdaterMenuFactory).
        menus.registerMenuAction(CommonMenus.HELP, {
            commandId: UpdaterCommands.CHECK.id,
            label: UpdaterCommands.CHECK.label
        });
    }

    onDidInitializeLayout(): void {
        setTimeout(() => {
            this.connect().catch(error => console.warn('Forge updater: cannot connect to main', error));
        }, CONNECT_DELAY_MS);
    }

    /** Opens the connection: listens for states, sends the preference, shows the current state. */
    protected connect(): Promise<UpdateServer> {
        if (!this.connected) {
            this.connected = this.doConnect();
            this.connected.catch(() => {
                this.connected = undefined;
            });
        }
        return this.connected;
    }

    protected async doConnect(): Promise<UpdateServer> {
        const server = this.serverProvider();
        this.client.onDidChangeState(state => this.onState(state));
        await this.preferences.ready;
        const pushSettings = (): Promise<void> =>
            server.configure({ checkAutomatically: this.preferences.get<boolean>(CHECK_AUTOMATICALLY_PREFERENCE, true) !== false });
        this.preferences.onPreferenceChanged(event => {
            if (event.preferenceName === CHECK_AUTOMATICALLY_PREFERENCE) {
                pushSettings().catch(error => console.warn('Forge updater: configure failed', error));
            }
        });
        await pushSettings();
        const state = await server.getState();
        // A download started in another view (or before this view connected) is shown here too.
        if (state.kind === 'downloading' || state.kind === 'ready') {
            this.onState(state);
        } else {
            this.state = state;
        }
        return server;
    }

    protected onState(state: UpdateState): void {
        this.state = state;
        if (this.userCheckRunning && (state.kind === 'checking' || state.kind === 'available' || state.kind === 'up-to-date' || state.kind === 'error')) {
            return;
        }
        if (!this.presenter && (state.kind === 'idle' || state.kind === 'checking' || state.kind === 'up-to-date' || state.kind === 'disabled' || state.kind === 'error')) {
            // Nothing to show: don't load the presenter for it.
            return;
        }
        const visible = document.visibilityState === 'visible';
        this.loadPresenter().then(presenter => presenter.onState(state, visible), error => console.error('Forge updater', error));
    }

    protected async checkForUpdates(): Promise<void> {
        const server = await this.connect();
        this.userCheckRunning = true;
        let state: UpdateState;
        let currentVersion: string;
        try {
            [state, currentVersion] = await Promise.all([server.check(true), server.getCurrentVersion()]);
        } catch (error) {
            this.messages.error(`Update check failed: ${error instanceof Error ? error.message : String(error)}`);
            return;
        } finally {
            this.userCheckRunning = false;
        }
        this.state = state;
        await (await this.loadPresenter()).reportUserCheck(state, currentVersion);
    }

    protected loadPresenter(): Promise<UpdatePresenter> {
        if (!this.presenter) {
            this.presenter = this.createPresenter();
            this.presenter.catch(() => {
                this.presenter = undefined;
            });
        }
        return this.presenter;
    }

    protected async createPresenter(): Promise<UpdatePresenter> {
        const [server, { UpdatePresenter: Presenter }] = await Promise.all([this.connect(), import('./update-presenter.js')]);
        return new Presenter({
            server,
            messages: this.messages,
            statusBar: this.statusBar,
            openExternal: url => this.windowService.openNewWindow(url, { external: true })
        });
    }
}
