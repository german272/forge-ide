import type { MessageService } from '@theia/core/lib/common/message-service';
import type { StatusBar } from '@theia/core/lib/browser/status-bar/status-bar';
import { StatusBarAlignment } from '@theia/core/lib/browser/status-bar/status-bar-types';
import { ForgeUpdateCommands } from '@forge/core';
import type { UpdateServer, UpdateState } from '../common/update-protocol.js';
import { availableMessage, readyMessage, updateStatusText, upToDateMessage } from '../common/update-messages.js';

/** Status bar item id and class (e2e: `#forge-update-status`, `.forge-update-status`). */
export const UPDATE_STATUS_ID = 'forge-update-status';

const ACTION_DOWNLOAD = 'Download';
const ACTION_RELEASE_NOTES = 'Release Notes';
const ACTION_LATER = 'Later';
const ACTION_RESTART = 'Restart to Update';

export interface UpdatePresenterServices {
    readonly server: UpdateServer;
    readonly messages: MessageService;
    readonly statusBar: StatusBar;
    readonly openExternal: (url: string) => void;
}

/**
 * The visible part of the updater in one project view (loaded lazily on the first state worth showing):
 * the status bar item while downloading / when ready and the notifications.
 */
export class UpdatePresenter {

    /** `available:<v>` / `ready:<v>` already shown in this view. */
    protected readonly notified = new Set<string>();
    protected statusShown = false;
    /** A download started from this view: its errors are reported here. */
    protected downloadStartedHere = false;

    constructor(protected readonly services: UpdatePresenterServices) { }

    /** Every state push from main. `visible`: this view is the one on screen. */
    onState(state: UpdateState, visible: boolean): void {
        this.showStatus(state);
        if (state.kind === 'error' && this.downloadStartedHere) {
            this.downloadStartedHere = false;
            this.services.messages.error(state.message);
            return;
        }
        if (state.kind === 'ready') {
            if (this.downloadStartedHere || visible) {
                this.downloadStartedHere = false;
                this.notify(state, false);
            }
            return;
        }
        if (state.kind === 'available' && visible) {
            this.notify(state, false);
        }
    }

    /** The result of a «Check for Updates…» run from this view: always tells the user something. */
    async reportUserCheck(state: UpdateState, currentVersion: string): Promise<void> {
        this.showStatus(state);
        switch (state.kind) {
            case 'disabled':
                this.services.messages.info(state.reason);
                return;
            case 'up-to-date':
                this.services.messages.info(upToDateMessage(state.currentVersion));
                return;
            case 'error':
                this.services.messages.error(state.message);
                return;
            case 'checking':
                this.services.messages.info('Already checking for updates…');
                return;
            case 'downloading':
                this.services.messages.info(`Forge IDE ${state.version} is being downloaded.`);
                return;
            case 'idle':
                this.services.messages.info(upToDateMessage(currentVersion));
                return;
            case 'available':
            case 'ready':
                await this.notify(state, true, currentVersion);
                return;
        }
    }

    showStatus(state: UpdateState): void {
        const status = updateStatusText(state);
        if (!status) {
            if (this.statusShown) {
                this.statusShown = false;
                this.services.statusBar.removeElement(UPDATE_STATUS_ID).catch(error => console.error('Forge updater: status bar', error));
            }
            return;
        }
        this.statusShown = true;
        const restart = state.kind === 'ready' && !state.installBlockedReason;
        this.services.statusBar.setElement(UPDATE_STATUS_ID, {
            name: 'Forge IDE Update',
            text: status.text,
            tooltip: status.tooltip,
            alignment: StatusBarAlignment.RIGHT,
            priority: 200,
            className: UPDATE_STATUS_ID,
            ...(restart ? { command: ForgeUpdateCommands.RESTART_AND_INSTALL } : {}),
            accessibilityInformation: { label: status.tooltip, role: restart ? 'button' : 'status' }
        }).catch(error => console.error('Forge updater: status bar', error));
    }

    /** Starts the download (Download button, «Download Update» command); errors are reported in this view. */
    async download(): Promise<void> {
        this.downloadStartedHere = true;
        try {
            const state = await this.services.server.download();
            this.showStatus(state);
            if (state.kind === 'ready') {
                this.downloadStartedHere = false;
                await this.notify(state, true);
            }
        } catch (error) {
            this.downloadStartedHere = false;
            this.services.messages.error(error instanceof Error ? error.message : String(error));
        }
    }

    async restartAndInstall(): Promise<void> {
        try {
            await this.services.server.restartAndInstall();
        } catch (error) {
            this.services.messages.error(`Can't install the update: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    protected async notify(state: Extract<UpdateState, { kind: 'available' | 'ready' }>, force: boolean, currentVersion?: string): Promise<void> {
        const key = `${state.kind}:${state.version}`;
        if (!force && this.notified.has(key)) {
            return;
        }
        this.notified.add(key);
        if (state.kind === 'available') {
            const actions = [ACTION_DOWNLOAD, ...(state.releaseUrl ? [ACTION_RELEASE_NOTES] : []), ACTION_LATER];
            const choice = await this.services.messages.info(availableMessage(state.version, currentVersion, state.sizeBytes), ...actions);
            if (choice === ACTION_DOWNLOAD) {
                await this.download();
            } else if (choice === ACTION_RELEASE_NOTES && state.releaseUrl) {
                this.services.openExternal(state.releaseUrl);
            }
            return;
        }
        if (state.installBlockedReason) {
            const actions = state.releaseUrl ? [ACTION_RELEASE_NOTES] : [];
            const choice = await this.services.messages.info(readyMessage(state.version, state.installBlockedReason), ...actions);
            if (choice === ACTION_RELEASE_NOTES && state.releaseUrl) {
                this.services.openExternal(state.releaseUrl);
            }
            return;
        }
        const choice = await this.services.messages.info(readyMessage(state.version, undefined), ACTION_RESTART, ACTION_LATER);
        if (choice === ACTION_RESTART) {
            await this.restartAndInstall();
        }
    }
}
