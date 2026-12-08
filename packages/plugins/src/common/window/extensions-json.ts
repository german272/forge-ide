/**
 * `.vscode/extensions.json` of a project (stage 7): `{ "recommendations": [...], "unwantedRecommendations": [...] }`
 * in JSONC (comments and trailing commas allowed, like VS Code reads it).
 */

export interface ExtensionRecommendations {
    /** Lower-case plugin ids recommended for the project, minus the unwanted ones, in file order. */
    readonly recommendations: readonly string[];
    readonly unwanted: readonly string[];
    /** Set when the file could not be parsed: nothing is recommended then. */
    readonly error?: string;
}

/** Removes `//` and `/* *\/` comments outside strings and trailing commas before `}` / `]`. */
export function stripJsonc(text: string): string {
    let result = '';
    let index = 0;
    const length = text.length;
    while (index < length) {
        const char = text[index];
        if (char === '"') {
            const start = index;
            index++;
            while (index < length && text[index] !== '"') {
                index += text[index] === '\\' ? 2 : 1;
            }
            index++;
            result += text.slice(start, index);
        } else if (char === '/' && text[index + 1] === '/') {
            while (index < length && text[index] !== '\n') {
                index++;
            }
        } else if (char === '/' && text[index + 1] === '*') {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? length : end + 2;
        } else {
            result += char;
            index++;
        }
    }
    return removeTrailingCommas(result);
}

function removeTrailingCommas(text: string): string {
    let result = '';
    let index = 0;
    while (index < text.length) {
        const char = text[index];
        if (char === '"') {
            const start = index;
            index++;
            while (index < text.length && text[index] !== '"') {
                index += text[index] === '\\' ? 2 : 1;
            }
            index++;
            result += text.slice(start, index);
            continue;
        }
        if (char === ',') {
            let next = index + 1;
            while (next < text.length && /\s/.test(text[next])) {
                next++;
            }
            if (text[next] === '}' || text[next] === ']') {
                index++;
                continue;
            }
        }
        result += char;
        index++;
    }
    return result;
}

const PLUGIN_ID = /^[a-z0-9][a-z0-9-_]*\.[a-z0-9][a-z0-9-_.]*$/i;

/** True for an unversioned plugin id `publisher.name`. */
export function isPluginId(value: string): boolean {
    return PLUGIN_ID.test(value);
}

function idList(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const ids: string[] = [];
    for (const item of value) {
        if (typeof item === 'string') {
            const id = item.trim().toLowerCase();
            if (isPluginId(id) && !ids.includes(id)) {
                ids.push(id);
            }
        }
    }
    return ids;
}

export function parseExtensionsJson(text: string): ExtensionRecommendations {
    let json: unknown;
    try {
        json = text.trim() === '' ? {} : JSON.parse(stripJsonc(text));
    } catch (error) {
        return { recommendations: [], unwanted: [], error: error instanceof Error ? error.message : String(error) };
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json)) {
        return { recommendations: [], unwanted: [], error: 'extensions.json is not an object' };
    }
    const record = json as Record<string, unknown>;
    const unwanted = idList(record.unwantedRecommendations);
    const recommendations = idList(record.recommendations).filter(id => !unwanted.includes(id));
    return { recommendations, unwanted };
}

/** Recommended ids that are not installed (ids compare case-insensitively). */
export function missingRecommendations(recommendations: readonly string[], installedIds: Iterable<string>): string[] {
    const installed = new Set<string>();
    for (const id of installedIds) {
        installed.add(id.toLowerCase());
    }
    return recommendations.filter(id => !installed.has(id.toLowerCase()));
}

/** Ids of `missing` that were not announced before: the notification shows only when there are new ones. */
export function unannouncedRecommendations(missing: readonly string[], announced: readonly string[]): string[] {
    const seen = new Set(announced.map(id => id.toLowerCase()));
    return missing.filter(id => !seen.has(id.toLowerCase()));
}
