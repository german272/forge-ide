import { createHash } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as path from 'path';

/**
 * A tiny local stand-in for the GitHub Releases API, enough for Forge's updater (packages/updater):
 *
 *   GET /repos/<owner>/<name>/releases/latest  → release JSON (tag_name, html_url, body, assets[] with
 *                                                 name, size, browser_download_url) or 404 when no release
 *   GET /<owner>/<name>/releases/download/<tag>/<asset>
 *                                              → 302 to /assets/<tag>/<asset> (like GitHub's CDN redirect)
 *   GET /assets/<tag>/<asset>                  → the asset bytes
 *
 * Usage (e2e):
 *
 *     const github = await startFakeGitHubReleases({ repository: 'forge-e2e/forge-ide' });
 *     github.setRelease({ tag: 'v0.0.2', assets: [
 *         { name: 'Forge-IDE-0.0.2-mac-arm64.zip', file: '/path/to/Forge-IDE-0.0.2-mac-arm64.zip' },
 *         { name: 'latest-mac.yml', file: '/path/to/latest-mac.yml' }          // or `content: '...'`
 *     ] });
 *     // or: github.setRelease(releaseFromFiles('0.0.2', [zipPath])) — writes latest-mac.yml from the files
 *     launchForge({ ..., env: { ...github.env } });   // FORGE_UPDATE_REPOSITORY + FORGE_UPDATE_API_BASE
 *     ...
 *     await github.close();
 *
 * `requests` records every request path (to assert what the app fetched). Binds 127.0.0.1 on a free port.
 */

export interface FakeReleaseAsset {
    /** Asset name as it appears on the release page. */
    readonly name: string;
    /** Served from this file (read on every request) … */
    readonly file?: string;
    /** … or this content. */
    readonly content?: string | Buffer;
}

export interface FakeRelease {
    /** Tag, e.g. `v0.0.2`. */
    readonly tag: string;
    readonly body?: string;
    readonly assets: readonly FakeReleaseAsset[];
}

export interface FakeGitHubReleases {
    /** `http://127.0.0.1:<port>`: the value of FORGE_UPDATE_API_BASE. */
    readonly apiBase: string;
    /** `owner/name`: the value of FORGE_UPDATE_REPOSITORY. */
    readonly repository: string;
    /** Both variables, ready to pass to `launchForge({ env })`. */
    readonly env: Readonly<Record<string, string>>;
    /** Request paths in order. */
    readonly requests: readonly string[];
    /** The release served as "latest"; undefined → 404 (no release yet). */
    setRelease(release: FakeRelease | undefined): void;
    close(): Promise<void>;
}

export interface FakeGitHubOptions {
    readonly repository?: string;
    readonly release?: FakeRelease;
}

function assetBytes(asset: FakeReleaseAsset): Buffer {
    if (asset.file) {
        return fs.readFileSync(asset.file);
    }
    return Buffer.isBuffer(asset.content) ? asset.content : Buffer.from(asset.content ?? '');
}

export async function startFakeGitHubReleases(options: FakeGitHubOptions = {}): Promise<FakeGitHubReleases> {
    const repository = options.repository ?? 'forge-e2e/forge-ide';
    let release = options.release;
    const requests: string[] = [];
    let base = '';

    const server = http.createServer((req, res) => {
        const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
        requests.push(url);
        const send = (status: number, body: string | Buffer, type = 'application/json'): void => {
            res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
            res.end(body);
        };
        if (req.method !== 'GET') {
            send(405, JSON.stringify({ message: 'Method Not Allowed' }));
            return;
        }
        if (url === `/repos/${repository}/releases/latest`) {
            if (!release) {
                send(404, JSON.stringify({ message: 'Not Found', documentation_url: 'https://docs.github.com/rest/releases/releases#get-the-latest-release' }));
                return;
            }
            const current = release;
            send(200, JSON.stringify({
                tag_name: current.tag,
                name: current.tag,
                html_url: `${base}/${repository}/releases/tag/${current.tag}`,
                body: current.body ?? `Release ${current.tag}`,
                draft: false,
                prerelease: false,
                assets: current.assets.map((asset, index) => ({
                    id: index + 1,
                    name: asset.name,
                    size: assetBytes(asset).length,
                    browser_download_url: `${base}/${repository}/releases/download/${current.tag}/${encodeURIComponent(asset.name)}`
                }))
            }));
            return;
        }
        const download = new RegExp(`^/${repository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/releases/download/([^/]+)/(.+)$`).exec(url);
        if (download) {
            res.writeHead(302, { Location: `/assets/${encodeURIComponent(download[1])}/${encodeURIComponent(download[2])}` });
            res.end();
            return;
        }
        const asset = /^\/assets\/([^/]+)\/(.+)$/.exec(url);
        const found = asset && release?.tag === asset[1] ? release.assets.find(a => a.name === asset[2]) : undefined;
        if (found) {
            send(200, assetBytes(found), 'application/octet-stream');
            return;
        }
        send(404, JSON.stringify({ message: 'Not Found' }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    return {
        apiBase: base,
        repository,
        env: { FORGE_UPDATE_REPOSITORY: repository, FORGE_UPDATE_API_BASE: base },
        requests,
        setRelease: next => {
            release = next;
        },
        close: () => new Promise<void>(resolve => {
            server.closeAllConnections();
            server.close(() => resolve());
        })
    };
}

export interface LatestMacFile {
    /** Asset file name (`Forge-IDE-0.0.2-mac-arm64.zip`). */
    readonly url: string;
    /** Base64 SHA-512 (electron-builder's format). */
    readonly sha512: string;
    readonly size: number;
}

/** Base64 SHA-512 and size of a file, as electron-builder writes them. */
export function describeFile(file: string): LatestMacFile {
    const bytes = fs.readFileSync(file);
    return { url: path.basename(file), sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length };
}

/** electron-builder's `latest-mac.yml` for `files` (the first one is also the top-level path / sha512). */
export function latestMacYml(version: string, files: readonly LatestMacFile[], releaseDate = new Date().toISOString()): string {
    const lines = [`version: ${version}`, 'files:'];
    for (const file of files) {
        lines.push(`  - url: ${file.url}`, `    sha512: ${file.sha512}`, `    size: ${file.size}`);
    }
    if (files[0]) {
        lines.push(`path: ${files[0].url}`, `sha512: ${files[0].sha512}`);
    }
    lines.push(`releaseDate: '${releaseDate}'`);
    return lines.join('\n') + '\n';
}

/**
 * A release `v<version>` serving `files` plus a generated `latest-mac.yml`. `override` replaces fields of the
 * yml entries (e.g. `{ sha512: 'bad' }` for a corrupted feed).
 */
export function releaseFromFiles(version: string, files: readonly string[], override: Partial<LatestMacFile> = {}): FakeRelease {
    const described = files.map(file => ({ ...describeFile(file), ...override }));
    return {
        tag: `v${version}`,
        body: `Forge IDE ${version}`,
        assets: [
            ...files.map(file => ({ name: path.basename(file), file })),
            { name: 'latest-mac.yml', content: latestMacYml(version, described) }
        ]
    };
}
