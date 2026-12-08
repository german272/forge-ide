/**
 * Per-project plugin enablement (stage 7). Global enable / disable is Theia's own (`PluginServer.enablePlugin` /
 * `disablePlugin`, stored in the user settings). On top of it a project can disable plugins for itself:
 * `<FORGE_HOME>/projects/<projectId>/plugins.json` = `{ "disabled": ["publisher.name", …] }`.
 * The project's frontend filters these plugins out before its plugin host starts; a change applies after the
 * project view reloads (like VS Code's "Reload Required").
 */

export const PLUGIN_ENABLEMENT_PATH = '/services/forge-plugin-enablement';

export interface ProjectPluginSettings {
    /** Unversioned plugin ids disabled for the project. */
    readonly disabled: readonly string[];
}

export interface PluginEnablementServer {
    getProjectSettings(projectId: string): Promise<ProjectPluginSettings>;
    setDisabledForProject(projectId: string, pluginId: string, disabled: boolean): Promise<ProjectPluginSettings>;
}
