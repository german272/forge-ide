import { createWriteStream, promises as fs } from 'fs';
import * as http from 'http';
import * as https from 'https';

/** HTTP GET with redirects (GitHub asset URLs redirect to a CDN), no dependencies. */

export const USER_AGENT = 'Forge-IDE-Updater';
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;

export class HttpError extends Error {
    constructor(readonly status: number, readonly url: string, message?: string) {
        super(message ?? `HTTP ${status} for ${url}`);
        this.name = 'HttpError';
    }
}

export interface RequestOptions {
    readonly accept?: string;
    /** Socket inactivity timeout. */
    readonly timeoutMs?: number;
}

function isRedirect(status: number): boolean {
    return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** Opens a GET response with status 200, following up to 5 redirects; never downgrades https to http. */
function open(url: string, options: RequestOptions, redirectsLeft = MAX_REDIRECTS): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            reject(new Error(`Invalid URL: ${url}`));
            return;
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            reject(new Error(`Unsupported URL: ${url}`));
            return;
        }
        const transport = parsed.protocol === 'https:' ? https : http;
        const request = transport.get(parsed, {
            headers: { 'User-Agent': USER_AGENT, 'Accept': options.accept ?? '*/*' },
            timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
        }, response => {
            const status = response.statusCode ?? 0;
            if (isRedirect(status) && response.headers.location) {
                response.resume();
                if (redirectsLeft <= 0) {
                    reject(new Error(`Too many redirects: ${url}`));
                    return;
                }
                const next = new URL(response.headers.location, parsed).toString();
                if (parsed.protocol === 'https:' && next.startsWith('http:')) {
                    reject(new Error(`Refusing a redirect from https to http: ${next}`));
                    return;
                }
                open(next, options, redirectsLeft - 1).then(resolve, reject);
                return;
            }
            if (status !== 200) {
                response.resume();
                reject(new HttpError(status, url));
                return;
            }
            resolve(response);
        });
        request.on('timeout', () => request.destroy(new Error(`Timed out: ${url}`)));
        request.on('error', reject);
    });
}

async function readAll(response: http.IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
        chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
}

export async function fetchText(url: string, options: RequestOptions = {}): Promise<string> {
    return (await readAll(await open(url, options))).toString('utf8');
}

export async function fetchJson(url: string, options: RequestOptions = {}): Promise<unknown> {
    const text = await fetchText(url, { accept: 'application/vnd.github+json', ...options });
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(`Invalid JSON from ${url}`);
    }
}

export type DownloadProgress = (receivedBytes: number, totalBytes: number | undefined) => void;

/** Streams `url` into `dest` (replaced), reporting progress; a partial file is removed on failure. */
export async function downloadFile(url: string, dest: string, onProgress?: DownloadProgress, options: RequestOptions = {}): Promise<void> {
    const response = await open(url, { accept: 'application/octet-stream', ...options });
    const lengthHeader = response.headers['content-length'];
    const total = lengthHeader !== undefined && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : undefined;
    let received = 0;
    const out = createWriteStream(dest);
    try {
        await new Promise<void>((resolve, reject) => {
            response.on('data', (chunk: Buffer) => {
                received += chunk.length;
                onProgress?.(received, total);
            });
            response.on('error', reject);
            response.on('aborted', () => reject(new Error(`Download interrupted: ${url}`)));
            out.on('error', reject);
            out.on('finish', () => resolve());
            response.pipe(out);
        });
        if (total !== undefined && received !== total) {
            throw new Error(`Download incomplete: ${received} of ${total} bytes`);
        }
    } catch (error) {
        out.destroy();
        await fs.rm(dest, { force: true });
        throw error;
    }
}
