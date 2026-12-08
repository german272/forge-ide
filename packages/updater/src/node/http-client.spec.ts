import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { downloadFile, fetchJson, fetchText, HttpError, USER_AGENT } from './http-client.js';

describe('http client', () => {

    let server: http.Server;
    let base: string;
    let dir: string;
    const payload = Buffer.alloc(300_000, 7);
    const userAgents: string[] = [];

    before(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-updater-http-'));
        server = http.createServer((req, res) => {
            userAgents.push(String(req.headers['user-agent']));
            switch (req.url) {
                case '/json': res.setHeader('Content-Type', 'application/json'); res.end('{"a":1}'); return;
                case '/bad-json': res.end('{nope'); return;
                case '/text': res.end('hello'); return;
                case '/redirect': res.writeHead(302, { Location: '/hop' }); res.end(); return;
                case '/hop': res.writeHead(307, { Location: `${base}/file` }); res.end(); return;
                case '/loop': res.writeHead(302, { Location: '/loop' }); res.end(); return;
                case '/file': res.setHeader('Content-Length', String(payload.length)); res.end(payload); return;
                case '/truncated':
                    res.setHeader('Content-Length', String(payload.length));
                    res.write(payload.subarray(0, 1000));
                    setTimeout(() => res.destroy(), 20);
                    return;
                default: res.statusCode = 404; res.end('missing');
            }
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('fetches JSON and text with our User-Agent', async () => {
        assert.deepStrictEqual(await fetchJson(`${base}/json`), { a: 1 });
        assert.strictEqual(await fetchText(`${base}/text`), 'hello');
        assert.ok(userAgents.every(agent => agent === USER_AGENT));
        await assert.rejects(fetchJson(`${base}/bad-json`), /Invalid JSON/);
    });

    it('reports HTTP errors with the status', async () => {
        await assert.rejects(fetchText(`${base}/nothing`), (error: unknown) => error instanceof HttpError && error.status === 404);
    });

    it('follows redirects and reports progress', async () => {
        const dest = path.join(dir, 'file.bin');
        const progress: Array<[number, number | undefined]> = [];
        await downloadFile(`${base}/redirect`, dest, (received, total) => progress.push([received, total]));
        assert.deepStrictEqual(fs.readFileSync(dest), payload);
        assert.ok(progress.length > 0);
        assert.deepStrictEqual(progress[progress.length - 1], [payload.length, payload.length]);
    });

    it('stops redirect loops', async () => {
        await assert.rejects(fetchText(`${base}/loop`), /Too many redirects/);
    });

    it('removes a partial download', async () => {
        const dest = path.join(dir, 'partial.bin');
        await assert.rejects(downloadFile(`${base}/truncated`, dest));
        assert.strictEqual(fs.existsSync(dest), false);
    });
});
