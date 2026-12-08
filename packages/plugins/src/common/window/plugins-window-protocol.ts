/**
 * Plugins window (stage 7): backend service, command arguments and results. See docs/stage7-design.md «Окно Plugins».
 */

export const PLUGINS_WINDOW_PATH = '/services/forge-plugins-window';

/** What the window needs from a `.vsix` before installing it (its `extension/package.json`). */
export interface VsixManifest {
    /** Unversioned lower-case id `publisher.name`. */
    readonly id: string;
    readonly publisher: string;
    readonly name: string;
    readonly version: string;
    readonly displayName?: string;
    readonly description?: string;
    /** `engines.vscode` */
    readonly engine?: string;
}

export interface PluginsWindowServer {
    /** Reads `extension/package.json` of a `.vsix`; rejects when the file is missing or not a VS Code extension. */
    readVsixManifest(path: string): Promise<VsixManifest>;
}

/** Extracts the manifest fields from a parsed `package.json`; undefined when it is not a VS Code extension. */
export function vsixManifestFromPackageJson(json: unknown): VsixManifest | undefined {
    if (typeof json !== 'object' || json === null) {
        return undefined;
    }
    const record = json as Record<string, unknown>;
    const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
    const name = text(record.name);
    const version = text(record.version);
    if (!name || !version) {
        return undefined;
    }
    // Theia uses `undefined` as the publisher of a plugin without one (PluginIdentifiers.componentsToUnversionedId).
    const publisher = text(record.publisher) ?? 'undefined';
    const engines = record.engines;
    const engine = typeof engines === 'object' && engines !== null ? text((engines as Record<string, unknown>).vscode) : undefined;
    return {
        id: `${publisher}.${name}`.toLowerCase(),
        publisher,
        name,
        version,
        ...(text(record.displayName) ? { displayName: text(record.displayName) } : {}),
        ...(text(record.description) ? { description: text(record.description) } : {}),
        ...(engine ? { engine } : {})
    };
}

export type PluginsWindowTab = 'marketplace' | 'installed';

/** Argument of `forge.plugins.open`: `{ tab?, query? }`; anything else (the toolbar passes a widget) is ignored. */
export interface PluginsWindowOpenArgs {
    readonly tab?: PluginsWindowTab;
    readonly query?: string;
}

export function parseOpenArgs(arg: unknown): PluginsWindowOpenArgs {
    if (typeof arg !== 'object' || arg === null) {
        return {};
    }
    const record = arg as Record<string, unknown>;
    const tab = record.tab === 'marketplace' || record.tab === 'installed' ? record.tab : undefined;
    const query = typeof record.query === 'string' ? record.query : undefined;
    return { ...(tab ? { tab } : {}), ...(query !== undefined ? { query } : {}) };
}

/**
 * Argument of `forge.plugins.installVsix`: an absolute path (programmatic install: an incompatible
 * `engines.vscode` only shows a warning notification), or `{ path, interactive: true }` (file dialog and drop:
 * an incompatible plugin asks «Install Anyway» first). No argument: a file dialog.
 */
export interface InstallVsixRequest {
    readonly path: string;
    readonly interactive: boolean;
}

export function parseInstallVsixArg(arg: unknown): InstallVsixRequest | undefined {
    if (typeof arg === 'string' && arg.trim() !== '') {
        return { path: arg, interactive: false };
    }
    if (typeof arg === 'object' && arg !== null) {
        const record = arg as Record<string, unknown>;
        if (typeof record.path === 'string' && record.path.trim() !== '') {
            return { path: record.path, interactive: record.interactive === true };
        }
    }
    return undefined;
}

/** `reinstalled`: the same id and version was installed already and its files were replaced (VS Code's reinstall). */
export type InstallVsixStatus = 'installed' | 'reinstalled' | 'cancelled';

/** Why an installed plugin is not running in this project view. */
export type NotLoadedReason = 'disabledGlobally' | 'disabledForProject' | 'reloadRequired' | 'timeout';

/** Result of `forge.plugins.installVsix` (see PluginOperations.installVsix in browser/window/ui/plugin-operations.ts). */
export interface InstallVsixResult {
    readonly status: InstallVsixStatus;
    readonly id: string;
    readonly version: string;
    /** The plugin is synced into this project's frontend and started in its plugin host. */
    readonly loaded: boolean;
    readonly notLoadedReason?: NotLoadedReason;
    /** False when `engines.vscode` asks for a newer VS Code API than the supported one. */
    readonly compatible: boolean;
}

/** True when every dropped file is a `.vsix` (mixed drops are left to the tree / editor). */
export function isVsixDrop(fileNames: readonly string[]): boolean {
    return fileNames.length > 0 && fileNames.every(name => /\.vsix$/i.test(name));
}
