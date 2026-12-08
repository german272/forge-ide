/**
 * Commands of the Plugins window besides the shared ids in `ForgePluginCommands` (@forge/core): global
 * enable / disable and uninstall. Argument: a plugin id; without one a quick pick asks.
 */
export namespace PluginsWindowCommands {
    export const DISABLE = 'forge.plugins.disable';
    export const ENABLE = 'forge.plugins.enable';
    export const UNINSTALL = 'forge.plugins.uninstall';
}

/** Widget id of the Plugins window (one per project view: every project is its own frontend). */
export const PLUGINS_WINDOW_WIDGET_ID = 'forge-plugins-window';

/** Theia's preferences (Settings) widget: the «Plugins» button sits on its tab-bar toolbar. */
export const SETTINGS_WIDGET_ID = 'settings_widget';
