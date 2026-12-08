/**
 * Compatibility defaults for plugins that look for tools bundled with VS Code (stage 7, smoke test finding).
 * Example: Todo Tree probes `vscode.env.appRoot + node_modules/@vscode/ripgrep/bin/rg`, which exists in
 * neither our dev app (hoisted node_modules) nor the packaged app (rg is `lib/backend/native/rg`). The backend
 * reports the paths of the tools it ships; the frontend turns them into *default* values of the plugins'
 * settings (Theia's default overrides, like `configurationDefaults`), so a user setting still wins.
 */

/** Paths of tools the backend ships (absolute; missing when not found). */
export interface PluginToolPaths {
    readonly ripgrep?: string;
}

export const PLUGIN_TOOL_PATHS_PATH = '/services/forge-plugin-tool-paths';

export interface PluginToolPathsServer {
    getToolPaths(): Promise<PluginToolPaths>;
}

/** Setting → tool it should point to. */
export const PLUGIN_TOOL_SETTINGS: Readonly<Record<string, keyof PluginToolPaths>> = {
    // Gruntfuggly.todo-tree: "todo-tree.ripgrep.ripgrep" (empty by default → probes VS Code's app folder).
    'todo-tree.ripgrep.ripgrep': 'ripgrep'
};

/** Default values to register: settings whose tool is known, not registered yet, and declared by a plugin. */
export function pendingToolDefaults(
    paths: PluginToolPaths,
    isDeclared: (key: string) => boolean,
    alreadyApplied: ReadonlySet<string>
): Array<[string, string]> {
    const result: Array<[string, string]> = [];
    for (const [key, tool] of Object.entries(PLUGIN_TOOL_SETTINGS)) {
        const value = paths[tool];
        if (value && !alreadyApplied.has(key) && isDeclared(key)) {
            result.push([key, value]);
        }
    }
    return result;
}

/** First existing candidate (the backend passes the bundle's `native/rg` first, then dev fallbacks). */
export function firstExisting(candidates: readonly (string | undefined)[], exists: (file: string) => boolean): string | undefined {
    return candidates.find((file): file is string => !!file && exists(file));
}
