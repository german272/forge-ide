import { detectPackageRunner, PackageRunner } from './script-discovery.js';

/**
 * «Dependencies not installed» (spec «Скрипты проекта в один клик»): a root `package.json` declares
 * dependencies, but `node_modules` is missing or lacks some of them. Pure logic; the backend
 * (node/dependency-service.ts) reads the root and the top level of node_modules, nothing deeper.
 */

export type DependencyState =
    /** No package.json, nothing declared, or a layout we do not check (Yarn Plug'n'Play). */
    | 'none'
    | 'installed'
    /** No node_modules at all. */
    | 'missing'
    /** node_modules exists, some declared packages are not in it. */
    | 'incomplete';

export interface DependencyStatus {
    readonly root: string;
    readonly state: DependencyState;
    readonly runner: PackageRunner;
    /** `npm install`, `yarn install`, `pnpm install`, `bun install`. */
    readonly installCommand: string;
    /** Declared in dependencies + devDependencies. */
    readonly declaredCount: number;
    readonly missingCount: number;
    /** The first missing package names (at most MAX_MISSING_NAMES), in declaration order. */
    readonly missing: readonly string[];
}

export const MAX_MISSING_NAMES = 8;

/** Root files that change the answer: watched by the backend. */
export const DEPENDENCY_ROOT_FILES: ReadonlySet<string> = new Set([
    'package.json', 'node_modules', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', '.pnp.cjs', '.pnp.js'
]);

export function installCommand(runner: PackageRunner): string {
    return `${runner} install`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Package names of `dependencies` and `devDependencies`, without duplicates. Optional and peer
 * dependencies may legitimately be absent and are not checked. Undefined for invalid JSON.
 */
export function declaredDependencies(packageJson: string): string[] | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(packageJson);
    } catch {
        return undefined;
    }
    if (!isRecord(parsed)) {
        return undefined;
    }
    const names: string[] = [];
    const seen = new Set<string>();
    for (const field of ['dependencies', 'devDependencies']) {
        const section = parsed[field];
        if (!isRecord(section)) {
            continue;
        }
        for (const name of Object.keys(section)) {
            if (!seen.has(name)) {
                seen.add(name);
                names.push(name);
            }
        }
    }
    return names;
}

/** `@scope/name` → `['@scope', 'name']`, `name` → `[name]`: the path inside node_modules. */
export function packagePath(name: string): string[] {
    return name.startsWith('@') && name.includes('/') ? name.split('/', 2) : [name];
}

export interface DependencyCheckInput {
    readonly root: string;
    /** Names in the project root. */
    readonly rootFiles: ReadonlySet<string>;
    /** Content of the root package.json, if any. */
    readonly packageJson: string | undefined;
    /** Is this package (as declared, `@scope/name` included) present in node_modules? */
    readonly isInstalled: (name: string) => boolean;
}

export function checkDependencies(input: DependencyCheckInput): DependencyStatus {
    const runner = detectPackageRunner(input.rootFiles, input.packageJson);
    const base = { root: input.root, runner, installCommand: installCommand(runner) };
    const declared = input.packageJson === undefined ? undefined : declaredDependencies(input.packageJson);
    const pnp = input.rootFiles.has('.pnp.cjs') || input.rootFiles.has('.pnp.js');
    if (!declared || declared.length === 0 || pnp) {
        return { ...base, state: 'none', declaredCount: declared?.length ?? 0, missingCount: 0, missing: [] };
    }
    if (!input.rootFiles.has('node_modules')) {
        return { ...base, state: 'missing', declaredCount: declared.length, missingCount: declared.length, missing: declared.slice(0, MAX_MISSING_NAMES) };
    }
    const missing = declared.filter(name => !input.isInstalled(name));
    return {
        ...base,
        state: missing.length === 0 ? 'installed' : 'incomplete',
        declaredCount: declared.length,
        missingCount: missing.length,
        missing: missing.slice(0, MAX_MISSING_NAMES)
    };
}

/** Does the status ask for an install? */
export function needsInstall(status: DependencyStatus | undefined): boolean {
    return status?.state === 'missing' || status?.state === 'incomplete';
}

/** Tooltip of the status bar entry. */
export function describeMissing(status: DependencyStatus): string {
    const action = `Click to run \`${status.installCommand}\`.`;
    if (status.state === 'missing') {
        return `node_modules is missing (${status.declaredCount} ${status.declaredCount === 1 ? 'package' : 'packages'} declared). ${action}`;
    }
    const more = status.missingCount > status.missing.length ? `, and ${status.missingCount - status.missing.length} more` : '';
    const noun = status.missingCount === 1 ? 'package is' : 'packages are';
    return `${status.missingCount} of ${status.declaredCount} ${noun} not installed: ${status.missing.join(', ')}${more}. ${action}`;
}
