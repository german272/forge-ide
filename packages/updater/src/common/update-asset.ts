import type { UpdateFileInfo } from './latest-mac-yml.js';

/** The fields of GitHub's `GET /repos/:owner/:repo/releases/latest` the updater uses. */
export interface GitHubRelease {
    readonly tagName: string;
    readonly htmlUrl?: string;
    readonly body?: string;
    readonly assets: readonly GitHubReleaseAsset[];
}

export interface GitHubReleaseAsset {
    readonly name: string;
    readonly browserDownloadUrl: string;
    readonly size?: number;
}

export const LATEST_MAC_YML = 'latest-mac.yml';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates GitHub's JSON; throws on a response of another shape. */
export function parseGitHubRelease(json: unknown): GitHubRelease {
    if (!isRecord(json) || typeof json.tag_name !== 'string' || !Array.isArray(json.assets)) {
        throw new Error('Unexpected response from GitHub Releases');
    }
    const assets: GitHubReleaseAsset[] = [];
    for (const asset of json.assets) {
        if (isRecord(asset) && typeof asset.name === 'string' && typeof asset.browser_download_url === 'string') {
            assets.push({
                name: asset.name,
                browserDownloadUrl: asset.browser_download_url,
                ...(typeof asset.size === 'number' ? { size: asset.size } : {})
            });
        }
    }
    return {
        tagName: json.tag_name,
        ...(typeof json.html_url === 'string' ? { htmlUrl: json.html_url } : {}),
        ...(typeof json.body === 'string' && json.body.trim() ? { body: json.body } : {}),
        assets
    };
}

/** Architecture as electron-builder names it (`arm64`, `x64`, `universal`). */
export type MacArch = 'arm64' | 'x64';

function fileName(url: string): string {
    const clean = url.split(/[?#]/)[0];
    return decodeURIComponent(clean.slice(clean.lastIndexOf('/') + 1));
}

/** Which arch a zip name targets: `…-mac-arm64.zip`, `…-arm64-mac.zip`, `…-universal.zip`…; undefined = no arch marker. */
function archOfZip(name: string): string | undefined {
    const match = /(?:^|[-_.])(arm64|x64|universal)(?=[-_.])/i.exec(name);
    return match ? match[1].toLowerCase() : undefined;
}

/**
 * Picks the zip for `arch` from the feed: the exact arch, then a universal build, then (x64 only: electron-builder
 * leaves the arch out of x64 names by default) a zip without an arch marker. dmg and blockmap files are never picked.
 */
export function selectUpdateFile(files: readonly UpdateFileInfo[], arch: string): UpdateFileInfo | undefined {
    const zips = files.filter(file => fileName(file.url).toLowerCase().endsWith('.zip'));
    const byArch = (wanted: string | undefined): UpdateFileInfo | undefined => zips.find(file => archOfZip(fileName(file.url)) === wanted);
    return byArch(arch) ?? byArch('universal') ?? (arch === 'x64' ? byArch(undefined) : undefined);
}

/** The release asset for a feed file (GitHub replaces spaces in asset names with dots). */
export function findReleaseAsset(release: GitHubRelease, file: UpdateFileInfo | string): GitHubReleaseAsset | undefined {
    const name = fileName(typeof file === 'string' ? file : file.url);
    return release.assets.find(asset => asset.name === name) ?? release.assets.find(asset => asset.name === name.replace(/ /g, '.'));
}

/** `owner/name` of a GitHub repository; anything else is rejected. */
export function isValidRepository(repository: string): boolean {
    return /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository) && !repository.endsWith('/.') && !repository.endsWith('/..');
}

export function latestReleaseUrl(apiBase: string, repository: string): string {
    return `${apiBase.replace(/\/+$/, '')}/repos/${repository}/releases/latest`;
}
