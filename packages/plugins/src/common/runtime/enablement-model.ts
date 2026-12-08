/**
 * `<FORGE_HOME>/projects/<projectId>/plugins.json` = `{ "disabled": ["publisher.name", …] }`: parsing and
 * changes (pure). Unknown keys are kept, ids are unversioned and lower-case like Theia's plugin model ids.
 */
import type { ProjectPluginSettings } from '../enablement-protocol.js';

export const PROJECT_PLUGINS_FILE = 'plugins.json';

export interface ProjectPluginsFile {
    readonly disabled: readonly string[];
    readonly [key: string]: unknown;
}

/** `Publisher.Name@1.2.3` → `publisher.name`; '' for nothing usable. */
export function normalizePluginId(id: string): string {
    const trimmed = id.trim().toLowerCase();
    const at = trimmed.lastIndexOf('@');
    return at > 0 ? trimmed.slice(0, at) : trimmed;
}

/** Project ids are uuids from packages/projects; anything that could escape the projects folder is refused. */
export function isSafeProjectId(projectId: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(projectId) && !projectId.includes('..');
}

function cleanIds(ids: readonly unknown[]): string[] {
    const set = new Set<string>();
    for (const id of ids) {
        if (typeof id === 'string') {
            const normalized = normalizePluginId(id);
            if (normalized) {
                set.add(normalized);
            }
        }
    }
    return [...set].sort();
}

/** Reads the file content; missing / malformed → nothing disabled. */
export function parseProjectPluginsFile(text: string | undefined): ProjectPluginsFile {
    if (!text) {
        return { disabled: [] };
    }
    try {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return { disabled: [] };
        }
        const record = value as Record<string, unknown>;
        const disabled = Array.isArray(record.disabled) ? cleanIds(record.disabled) : [];
        return { ...record, disabled };
    } catch {
        return { disabled: [] };
    }
}

export function withPluginDisabled(file: ProjectPluginsFile, pluginId: string, disabled: boolean): ProjectPluginsFile {
    const id = normalizePluginId(pluginId);
    if (!id) {
        return file;
    }
    const rest = file.disabled.filter(existing => existing !== id);
    return { ...file, disabled: cleanIds(disabled ? [...rest, id] : rest) };
}

export function toSettings(file: ProjectPluginsFile): ProjectPluginSettings {
    return { disabled: [...file.disabled] };
}

export function serializeProjectPluginsFile(file: ProjectPluginsFile): string {
    return `${JSON.stringify(file, undefined, 2)}\n`;
}
