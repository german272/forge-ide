/**
 * `engines.vscode` compatibility (stage 7, Plugins window). A VS Code extension declares the minimum VS Code
 * API it needs (`"^1.80.0"`, `">=1.75.0"`, `"1.90.x"`, `"*"`); VS Code itself only checks that minimum, and so
 * do we: a plugin whose minimum is newer than the API version Theia implements installs with a warning.
 */

export interface ApiVersion {
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
}

/** `1.144.0`, `1.80`, `1.80.x`, `v1.80.0`, `1.80.0-insider` → the numeric part; undefined when not a version. */
export function parseApiVersion(text: string): ApiVersion | undefined {
    const match = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:[-+].*)?$/i.exec(text.trim());
    if (!match) {
        return undefined;
    }
    const part = (value: string | undefined): number => value === undefined || !/^\d+$/.test(value) ? 0 : Number(value);
    return { major: Number(match[1]), minor: part(match[2]), patch: part(match[3]) };
}

export function compareApiVersions(a: ApiVersion, b: ApiVersion): number {
    return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export function formatApiVersion(version: ApiVersion): string {
    return `${version.major}.${version.minor}.${version.patch}`;
}

/**
 * The minimum VS Code version an `engines.vscode` range requires: the lowest lower bound over its `||`
 * alternatives. Undefined for `*`, an empty range, a range with only upper bounds or garbage — such a plugin
 * is treated as compatible (VS Code does the same).
 */
export function requiredApiVersion(engine: string | undefined): ApiVersion | undefined {
    if (engine === undefined) {
        return undefined;
    }
    let lowest: ApiVersion | undefined;
    for (const alternative of engine.split('||')) {
        const bound = lowerBound(alternative.trim());
        if (bound === undefined) {
            // One alternative accepts any version: the range has no minimum.
            return undefined;
        }
        if (!lowest || compareApiVersions(bound, lowest) < 0) {
            lowest = bound;
        }
    }
    return lowest;
}

/** Lower bound of one comparator set (`^1.2.3`, `>=1.2.3 <2`, `1.2.3 - 1.4`); undefined = none. */
function lowerBound(range: string): ApiVersion | undefined {
    if (range === '' || range === '*' || /^x$/i.test(range)) {
        return undefined;
    }
    const hyphen = /^(\S+)\s+-\s+\S+$/.exec(range);
    if (hyphen) {
        return parseApiVersion(hyphen[1]);
    }
    let bound: ApiVersion | undefined;
    for (const comparator of range.split(/\s+/)) {
        const match = /^(\^|~|>=|>|=|<=|<)?\s*(.+)$/.exec(comparator);
        if (!match) {
            continue;
        }
        const operator = match[1] ?? '';
        if (operator === '<' || operator === '<=') {
            continue;
        }
        const version = parseApiVersion(match[2]);
        if (version && (!bound || compareApiVersions(version, bound) > 0)) {
            bound = version;
        }
    }
    return bound;
}

export interface EngineCheck {
    /** False when the plugin needs a newer VS Code API than the supported one. */
    readonly compatible: boolean;
    /** The minimum the plugin declares (`1.95.0`), when it declares one. */
    readonly required?: string;
    readonly supported: string;
}

/** Compares a plugin's `engines.vscode` with the VS Code API version Theia supports (`1.144.0`). */
export function checkEngine(engine: string | undefined, supported: string): EngineCheck {
    const required = requiredApiVersion(engine);
    const supportedVersion = parseApiVersion(supported);
    if (!required) {
        return { compatible: true, supported };
    }
    const compatible = !supportedVersion || compareApiVersions(required, supportedVersion) <= 0;
    return { compatible, required: formatApiVersion(required), supported };
}

/**
 * Compares two plugin versions (semver-like: numeric parts, then a release ranks above its pre-releases).
 * Returns > 0 when `a` is newer.
 */
export function comparePluginVersions(a: string, b: string): number {
    const split = (value: string): { numbers: number[]; pre: string } => {
        const [main, ...pre] = value.trim().replace(/^v/i, '').split('-');
        return { numbers: main.split('.').map(part => Number.parseInt(part, 10) || 0), pre: pre.join('-') };
    };
    const left = split(a);
    const right = split(b);
    const length = Math.max(left.numbers.length, right.numbers.length);
    for (let index = 0; index < length; index++) {
        const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
        if (difference !== 0) {
            return difference;
        }
    }
    if (left.pre === right.pre) {
        return 0;
    }
    if (!left.pre) {
        return 1;
    }
    if (!right.pre) {
        return -1;
    }
    return left.pre.localeCompare(right.pre, undefined, { numeric: true });
}

export interface RegistryVersion {
    readonly version: string;
    readonly engines?: { readonly [engine: string]: string };
}

export interface PickedVersion {
    readonly version: string;
    readonly compatible: boolean;
    /** The minimum VS Code API of the picked version when it is incompatible. */
    readonly required?: string;
}

/** Open VSX namespaces of VS Code's own built-in extensions: their version follows the VS Code version. */
const BUILTIN_NAMESPACES = new Set(['vscode']);

/**
 * The version of an Open VSX search entry to offer (`allVersions` is newest first): the newest compatible one,
 * else the newest one flagged incompatible (installed only after «Install Anyway»). Built-in extensions
 * (`vscode.*`) are matched by their own version, like Theia's OVSX filter does.
 */
export function pickRegistryVersion(namespace: string, versions: readonly RegistryVersion[], supported: string): PickedVersion | undefined {
    if (versions.length === 0) {
        return undefined;
    }
    const supportedVersion = parseApiVersion(supported);
    const builtin = BUILTIN_NAMESPACES.has(namespace.toLowerCase());
    for (const candidate of versions) {
        if (builtin) {
            const own = parseApiVersion(candidate.version);
            if (!own || !supportedVersion || compareApiVersions(own, supportedVersion) <= 0) {
                return { version: candidate.version, compatible: true };
            }
        } else if (checkEngine(candidate.engines?.vscode, supported).compatible) {
            return { version: candidate.version, compatible: true };
        }
    }
    const newest = versions[0];
    const required = builtin ? newest.version : checkEngine(newest.engines?.vscode, supported).required;
    return { version: newest.version, compatible: false, ...(required ? { required } : {}) };
}
