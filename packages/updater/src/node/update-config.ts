import * as path from 'path';
import { isValidRepository } from '../common/update-asset.js';
import { UPDATE_ENV } from '../common/update-protocol.js';

export const DEFAULT_API_BASE = 'https://api.github.com';

export type Env = Readonly<Record<string, string | undefined>>;

export interface UpdateConfig {
    /** `owner/name`; undefined when updates are disabled. */
    readonly repository?: string;
    readonly apiBase: string;
    /** Set when updates are disabled (shown to the user on «Check for Updates…»). */
    readonly disabledReason?: string;
    readonly currentVersion: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `forge.updates.github` of the app's package.json, '' when absent. */
export function repositoryFromPackageJson(packageJson: unknown): string {
    if (!isRecord(packageJson) || !isRecord(packageJson.forge) || !isRecord(packageJson.forge.updates)) {
        return '';
    }
    const github = packageJson.forge.updates.github;
    return typeof github === 'string' ? github.trim() : '';
}

export function versionFromPackageJson(packageJson: unknown): string {
    return isRecord(packageJson) && typeof packageJson.version === 'string' ? packageJson.version : '0.0.0';
}

/**
 * Feed configuration from the app's package.json and the environment. Pure: the caller reads the file.
 * FORGE_UPDATE_REPOSITORY overrides the repository, FORGE_UPDATE_API_BASE the API host (http allowed there:
 * a local fake server in tests).
 */
export function resolveUpdateConfig(packageJson: unknown, env: Env, platform: string): UpdateConfig {
    const currentVersion = versionFromPackageJson(packageJson);
    const apiBaseOverride = env[UPDATE_ENV.API_BASE]?.trim();
    const apiBase = apiBaseOverride || DEFAULT_API_BASE;
    const repository = env[UPDATE_ENV.REPOSITORY]?.trim() || repositoryFromPackageJson(packageJson);
    const disabled = (reason: string): UpdateConfig => ({ apiBase, currentVersion, disabledReason: reason });
    if (platform !== 'darwin') {
        return disabled('Automatic updates are available on macOS only.');
    }
    if (!repository) {
        return disabled('Updates are not configured for this build: no GitHub repository is set (forge.updates.github).');
    }
    if (!isValidRepository(repository)) {
        return disabled(`Updates are misconfigured: "${repository}" is not a GitHub "owner/name".`);
    }
    if (!/^https?:\/\/[^/]+/.test(apiBase) || (!apiBaseOverride && !apiBase.startsWith('https://'))) {
        return disabled(`Updates are misconfigured: invalid API address "${apiBase}".`);
    }
    return { repository, apiBase, currentVersion };
}

export interface InstallTarget {
    /** The `.app` bundle the update replaces. */
    readonly target?: string;
    /** Why the update can't be installed (it can still be downloaded and verified). */
    readonly blockedReason?: string;
}

/** The running bundle of a packaged app: `<X>.app/Contents/MacOS/<exe>` → `<X>.app`. */
export function bundleOfExecutable(exePath: string): string | undefined {
    const bundle = path.dirname(path.dirname(path.dirname(exePath)));
    return bundle.endsWith('.app') && path.basename(path.dirname(exePath)) === 'MacOS' ? bundle : undefined;
}

/**
 * Which bundle an update replaces. FORGE_UPDATE_TEST_TARGET_APP (tests) wins; a packaged app replaces itself
 * unless it runs from a disk image or a translocated (quarantined, not moved) location; a development build
 * (`yarn start`) only downloads and verifies.
 */
export function resolveInstallTarget(isPackaged: boolean, exePath: string, env: Env): InstallTarget {
    const testTarget = env[UPDATE_ENV.TEST_TARGET_APP]?.trim();
    if (testTarget) {
        if (!path.isAbsolute(testTarget) || !testTarget.endsWith('.app')) {
            return { blockedReason: `${UPDATE_ENV.TEST_TARGET_APP} must be an absolute path to an .app bundle.` };
        }
        return { target: path.normalize(testTarget) };
    }
    if (!isPackaged) {
        return { blockedReason: 'This is a development build (not packaged): the update was downloaded and verified, but it can only be installed into a packaged Forge IDE.' };
    }
    const bundle = bundleOfExecutable(exePath);
    if (!bundle) {
        return { blockedReason: `Can't find the application bundle of ${exePath}.` };
    }
    if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) {
        return { target: bundle, blockedReason: 'Move Forge IDE to the Applications folder to install updates.' };
    }
    return { target: bundle };
}

/** Where the download is unpacked: next to the bundle (same volume, so the swap is a rename). */
export function stagingDirFor(target: string | undefined, fallbackDir: string): string {
    return target ? path.join(path.dirname(target), `.${path.basename(target, '.app')}.update`) : path.join(fallbackDir, 'forge-update');
}
