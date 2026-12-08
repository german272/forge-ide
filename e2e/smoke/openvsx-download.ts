import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Downloads the smoke-test plugins from the Open VSX REST API into a cache
 * (`~/.cache/forge-ide/smoke-plugins`, `FORGE_SMOKE_CACHE` overrides). A plugin already in the cache index is
 * reused without any network access; `FORGE_SMOKE_REFRESH=1` re-resolves everything.
 *
 * Version choice per plugin: the newest version whose `engines.vscode` accepts Theia's VS Code API version,
 * stable before pre-release, the macOS build of this machine's architecture (`darwin-arm64` / `darwin-x64`)
 * before the universal one. `extensionDependencies` and `extensionPack` members are resolved the same way and
 * installed first (members missing on Open VSX, e.g. Pylance, are skipped: Theia skips them too).
 */

export const OPEN_VSX_API = process.env.FORGE_SMOKE_OPENVSX_API ?? 'https://open-vsx.org/api';

export function defaultSmokeCacheDir(): string {
    return process.env.FORGE_SMOKE_CACHE ?? path.join(os.homedir(), '.cache', 'forge-ide', 'smoke-plugins');
}

export function macTargetPlatform(arch: string = process.arch): string {
    return arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64';
}

export interface CachedVsix {
    /** Canonical id as published (`namespace.name`). */
    readonly id: string;
    readonly version: string;
    readonly targetPlatform: string;
    readonly preRelease: boolean;
    readonly engine?: string;
    /** Absolute path of the .vsix in the cache. */
    readonly file: string;
    readonly sizeBytes: number;
    readonly dependencies: readonly string[];
    readonly extensionPack: readonly string[];
}

interface CacheIndex {
    readonly apiVersion: string;
    readonly targetPlatform: string;
    readonly entries: Record<string, CachedVsix>;
    /** Lower-case ids Open VSX does not have (pack members such as ms-python.vscode-pylance). */
    readonly unavailable: string[];
}

// ------------------------------------------------------------------------------------- pure helpers

interface ParsedVersion {
    readonly numbers: readonly number[];
    readonly prerelease: string;
}

function parseVersion(version: string): ParsedVersion {
    const [core, ...rest] = version.trim().replace(/^v/, '').split('-');
    const numbers = core.split('.').map(part => (/^\d+$/.test(part) ? Number(part) : 0));
    while (numbers.length < 3) {
        numbers.push(0);
    }
    return { numbers, prerelease: rest.join('-') };
}

/** semver-like comparison: negative when a < b. A version with a `-tag` sorts before the plain one. */
export function compareVersions(a: string, b: string): number {
    const left = parseVersion(a);
    const right = parseVersion(b);
    const length = Math.max(left.numbers.length, right.numbers.length);
    for (let i = 0; i < length; i++) {
        const diff = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
        if (diff !== 0) {
            return diff;
        }
    }
    if (left.prerelease === right.prerelease) {
        return 0;
    }
    if (!left.prerelease) {
        return 1;
    }
    if (!right.prerelease) {
        return -1;
    }
    return left.prerelease < right.prerelease ? -1 : 1;
}

/**
 * Whether `engines.vscode` accepts the host's API version. VS Code reads `^1.80.0` as "at least 1.80.0"
 * (any later 1.x), so does Theia; only the lower bound matters. `*` and a missing engine accept everything.
 */
export function isEngineCompatible(range: string | undefined, apiVersion: string): boolean {
    if (range === undefined || range.trim() === '' || range.trim() === '*') {
        return true;
    }
    const first = range.trim().split(/\s+/)[0].replace(/^(\^|~|>=|>|=)/, '').replace(/\.x/gi, '.0');
    if (!/^\d/.test(first)) {
        return true;
    }
    const minimum = parseVersion(first);
    return compareVersions(minimum.numbers.join('.'), apiVersion) <= 0;
}

export interface OpenVsxVersion {
    readonly namespace: string;
    readonly name: string;
    readonly version: string;
    readonly targetPlatform: string;
    readonly preRelease?: boolean;
    readonly engines?: Readonly<Record<string, string>>;
    readonly files: { readonly download: string; readonly sha256?: string };
    readonly dependencies?: ReadonlyArray<{ readonly namespace: string; readonly extension: string }>;
    readonly bundledExtensions?: ReadonlyArray<{ readonly namespace: string; readonly extension: string }>;
}

/** The best candidate: compatible stable > compatible pre-release; newest version; the platform build on a tie. */
export function pickVersion(candidates: readonly OpenVsxVersion[], apiVersion: string, platform: string): OpenVsxVersion | undefined {
    const compatible = candidates.filter(candidate => isEngineCompatible(candidate.engines?.vscode, apiVersion));
    const rank = (candidate: OpenVsxVersion): number => (candidate.targetPlatform === platform ? 1 : 0);
    const best = (list: readonly OpenVsxVersion[]): OpenVsxVersion | undefined => [...list].sort((a, b) =>
        compareVersions(b.version, a.version) || rank(b) - rank(a))[0];
    return best(compatible.filter(candidate => !candidate.preRelease)) ?? best(compatible);
}

// ------------------------------------------------------------------------------------------- network

async function fetchWithRetry(url: string, attempts = 3): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            const response = await fetch(url, { headers: { 'User-Agent': 'forge-ide-smoke-test' } });
            if (response.status === 404 || response.ok) {
                return response;
            }
            lastError = new Error(`${url}: HTTP ${response.status}`);
        } catch (error) {
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 1_000 * attempt));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

interface QueryPage {
    readonly extensions?: readonly OpenVsxVersion[];
    readonly totalSize?: number;
}

/**
 * All versions of one target, newest first, until a compatible stable version is seen (pages of 100;
 * rust-analyzer has ~1 600 versions, its stable ones after the nightly pre-releases).
 */
async function candidatesFor(id: string, targetPlatform: string, apiVersion: string): Promise<OpenVsxVersion[]> {
    const result: OpenVsxVersion[] = [];
    const pageSize = 100;
    for (let offset = 0; offset < 5_000; offset += pageSize) {
        const url = `${OPEN_VSX_API}/-/query?extensionId=${encodeURIComponent(id)}&targetPlatform=${targetPlatform}`
            + `&includeAllVersions=true&size=${pageSize}&offset=${offset}`;
        const response = await fetchWithRetry(url);
        if (response.status === 404) {
            return result;
        }
        const page = await response.json() as QueryPage;
        const extensions = page.extensions ?? [];
        result.push(...extensions);
        if (extensions.some(candidate => !candidate.preRelease && isEngineCompatible(candidate.engines?.vscode, apiVersion))) {
            return result;
        }
        if (extensions.length < pageSize || offset + pageSize >= (page.totalSize ?? 0)) {
            return result;
        }
    }
    return result;
}

async function download(version: OpenVsxVersion, target: string): Promise<number> {
    const response = await fetchWithRetry(version.files.download);
    if (!response.ok) {
        throw new Error(`${version.files.download}: HTTP ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (version.files.sha256) {
        const expected = await fetchWithRetry(version.files.sha256).then(r => (r.ok ? r.text() : undefined)).catch(() => undefined);
        const actual = createHash('sha256').update(bytes).digest('hex');
        if (expected && expected.trim().split(/\s+/)[0].toLowerCase() !== actual) {
            throw new Error(`${version.files.download}: sha256 mismatch`);
        }
    }
    const temp = `${target}.${process.pid}.part`;
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, target);
    return bytes.length;
}

// --------------------------------------------------------------------------------------------- cache

export interface EnsureOptions {
    /** Canonical ids to provide (the smoke list without built-ins). */
    readonly ids: readonly string[];
    /** Theia's VS Code API version (VSCODE_DEFAULT_API_VERSION). */
    readonly apiVersion: string;
    readonly cacheDir?: string;
    readonly targetPlatform?: string;
    /** Lower-case ids that are built into the app (plugins/): never downloaded, also as dependencies. */
    readonly builtIn?: ReadonlySet<string>;
    readonly refresh?: boolean;
    readonly log?: (line: string) => void;
}

export interface EnsureResult {
    /** Everything to install, dependencies before their dependents. */
    readonly installOrder: readonly CachedVsix[];
    /** By lower-case id, the requested ones and their dependencies. */
    readonly byId: ReadonlyMap<string, CachedVsix>;
    readonly unavailable: readonly string[];
    readonly downloadedBytes: number;
}

function readIndex(file: string, apiVersion: string, targetPlatform: string): CacheIndex {
    try {
        const index = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheIndex;
        if (index.apiVersion === apiVersion && index.targetPlatform === targetPlatform && index.entries) {
            return { ...index, unavailable: index.unavailable ?? [] };
        }
    } catch {
        // No index yet or a broken one: start over.
    }
    return { apiVersion, targetPlatform, entries: {}, unavailable: [] };
}

export async function ensureSmokeVsixes(options: EnsureOptions): Promise<EnsureResult> {
    const cacheDir = options.cacheDir ?? defaultSmokeCacheDir();
    const targetPlatform = options.targetPlatform ?? macTargetPlatform();
    const builtIn = options.builtIn ?? new Set<string>();
    const refresh = options.refresh ?? process.env.FORGE_SMOKE_REFRESH === '1';
    const log = options.log ?? (line => console.log(line));
    fs.mkdirSync(cacheDir, { recursive: true });
    const indexFile = path.join(cacheDir, 'index.json');
    const index = refresh ? { apiVersion: options.apiVersion, targetPlatform, entries: {}, unavailable: [] } : readIndex(indexFile, options.apiVersion, targetPlatform);
    const saveIndex = () => fs.writeFileSync(indexFile, `${JSON.stringify(index, undefined, 2)}\n`);
    const requested = new Set(options.ids.map(id => id.toLowerCase()));

    let downloadedBytes = 0;
    const byId = new Map<string, CachedVsix>();
    const installOrder: CachedVsix[] = [];
    const visiting = new Set<string>();

    const resolveOne = async (id: string): Promise<CachedVsix | undefined> => {
        const key = id.toLowerCase();
        const cached = index.entries[key];
        if (cached && fs.existsSync(cached.file)) {
            return cached;
        }
        if (index.unavailable.includes(key) && !requested.has(key)) {
            return undefined;
        }
        const candidates = [
            ...await candidatesFor(id, targetPlatform, options.apiVersion),
            ...await candidatesFor(id, 'universal', options.apiVersion)
        ];
        const chosen = pickVersion(candidates, options.apiVersion, targetPlatform);
        if (!chosen) {
            if (requested.has(key)) {
                throw new Error(`Open VSX has no version of ${id} compatible with VS Code API ${options.apiVersion}`);
            }
            log(`smoke: ${id} is not available on Open VSX, skipped`);
            index.unavailable.push(key);
            saveIndex();
            return undefined;
        }
        const canonical = `${chosen.namespace}.${chosen.name}`;
        const file = path.join(cacheDir, `${canonical}-${chosen.version}@${chosen.targetPlatform}.vsix`);
        if (!fs.existsSync(file)) {
            log(`smoke: downloading ${canonical} ${chosen.version} (${chosen.targetPlatform})…`);
            downloadedBytes += await download(chosen, file);
        }
        const entry: CachedVsix = {
            id: canonical,
            version: chosen.version,
            targetPlatform: chosen.targetPlatform,
            preRelease: !!chosen.preRelease,
            engine: chosen.engines?.vscode,
            file,
            sizeBytes: fs.statSync(file).size,
            dependencies: (chosen.dependencies ?? []).map(d => `${d.namespace}.${d.extension}`),
            extensionPack: (chosen.bundledExtensions ?? []).map(d => `${d.namespace}.${d.extension}`)
        };
        index.entries[key] = entry;
        saveIndex();
        return entry;
    };

    const visit = async (id: string): Promise<void> => {
        const key = id.toLowerCase();
        if (byId.has(key) || visiting.has(key) || builtIn.has(key)) {
            return;
        }
        visiting.add(key);
        const entry = await resolveOne(id);
        if (entry) {
            for (const dependency of [...entry.dependencies, ...entry.extensionPack]) {
                await visit(dependency);
            }
            byId.set(key, entry);
            installOrder.push(entry);
        }
        visiting.delete(key);
    };

    for (const id of options.ids) {
        await visit(id);
    }
    return { installOrder, byId, unavailable: [...index.unavailable], downloadedBytes };
}
