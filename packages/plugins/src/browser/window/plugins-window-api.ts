import type { Widget } from '@theia/core/lib/browser/widgets/widget';
import type { InstallVsixRequest, InstallVsixResult, PluginsWindowOpenArgs } from '../../common/window/plugins-window-protocol.js';

/** The frontend DI container (the lazy UI chunk resolves its services from it). */
export const PluginsWindowContainer = Symbol('PluginsWindowContainer');

/** RPC proxy of `PluginsWindowServer` (common/window/plugins-window-protocol.ts). */
export const PluginsWindowServerProxy = Symbol('PluginsWindowServerProxy');

/** The Plugins window widget (created by the lazy chunk). */
export interface PluginsWindowView extends Widget {
    /** Switches the tab and sets the search query (when given). */
    applyArgs(args: PluginsWindowOpenArgs): void;
}

/** The lazily loaded part: the window and every plugin operation. */
export interface PluginsWindowUi {
    createWidget(): PluginsWindowView;
    /**
     * Installs a `.vsix` (no request: a file dialog). See PluginOperations.installVsix (ui/plugin-operations.ts) for what the promise guarantees.
     * Resolves undefined when the dialog was cancelled.
     */
    installVsix(request: InstallVsixRequest | undefined): Promise<InstallVsixResult | undefined>;
    /** Global enable / disable (Theia's `PluginServer`); no id: a quick pick. */
    setEnabledGlobally(id: string | undefined, enabled: boolean): Promise<void>;
    /** No id: a quick pick of user-installed plugins. */
    uninstall(id: string | undefined): Promise<void>;
}
