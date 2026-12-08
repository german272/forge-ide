import { injectable } from '@theia/core/shared/inversify';
import { Emitter } from '@theia/core/lib/common/event';
import type { ForgeTerminalClient, ForgeTerminalServer, ShellEvent } from '../../common/terminal-protocol.js';
import type { ForgeTerminalPanelController } from '../terminal-service-api.js';

/** Receives the backend's pushes (JSON-RPC client side of ForgeTerminalServer). */
@injectable()
export class ForgeTerminalClientImpl implements ForgeTerminalClient {

    protected readonly onShellEventEmitter = new Emitter<ShellEvent>();
    readonly onShellEventReceived = this.onShellEventEmitter.event;
    protected readonly onScriptsChangedEmitter = new Emitter<string>();
    readonly onScriptsChangedReceived = this.onScriptsChangedEmitter.event;
    protected readonly onDependenciesChangedEmitter = new Emitter<string>();
    readonly onDependenciesChangedReceived = this.onDependenciesChangedEmitter.event;

    onShellEvent(event: ShellEvent): void {
        this.onShellEventEmitter.fire(event);
    }

    onScriptsChanged(root: string): void {
        this.onScriptsChangedEmitter.fire(root);
    }

    onDependenciesChanged(root: string): void {
        this.onDependenciesChangedEmitter.fire(root);
    }
}

/**
 * Resolves the RPC proxy on first use: the websocket channel is not opened while the window starts.
 */
export const ForgeTerminalServerProvider = Symbol('ForgeTerminalServerProvider');
export type ForgeTerminalServerProvider = () => ForgeTerminalServer;

/**
 * The panel controller is bound by the panel piece and depends on the service itself, so the service
 * resolves it lazily (undefined while no panel is bound, e.g. in unit setups).
 */
export const ForgeTerminalPanelControllerProvider = Symbol('ForgeTerminalPanelControllerProvider');
export type ForgeTerminalPanelControllerProvider = () => ForgeTerminalPanelController | undefined;
