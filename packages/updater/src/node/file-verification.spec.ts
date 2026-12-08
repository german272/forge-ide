import * as assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sha512Base64, UpdateVerificationError, verifyDownloadedFile } from './file-verification.js';

describe('download verification (sha512 + size)', () => {

    let dir: string;
    let file: string;
    const content = Buffer.from('Forge IDE update payload\n'.repeat(5000));
    const expected = createHash('sha512').update(content).digest('base64');

    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-updater-sha-'));
        file = path.join(dir, 'update.zip');
        fs.writeFileSync(file, content);
    });

    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('computes base64 sha512 like electron-builder', async () => {
        assert.strictEqual(await sha512Base64(file), expected);
    });

    it('accepts a matching file, also without padding or in the URL-safe alphabet', async () => {
        await verifyDownloadedFile(file, { sha512: expected, size: content.length });
        await verifyDownloadedFile(file, { sha512: expected.replace(/=+$/, '') });
        await verifyDownloadedFile(file, { sha512: expected.replace(/\+/g, '-').replace(/\//g, '_') });
    });

    it('rejects a size mismatch', async () => {
        await assert.rejects(verifyDownloadedFile(file, { sha512: expected, size: content.length + 1 }), (error: unknown) =>
            error instanceof UpdateVerificationError && /size mismatch/.test(error.message));
    });

    it('rejects a checksum mismatch', async () => {
        const other = createHash('sha512').update('something else').digest('base64');
        await assert.rejects(verifyDownloadedFile(file, { sha512: other, size: content.length }), (error: unknown) =>
            error instanceof UpdateVerificationError && /checksum mismatch/.test(error.message));
    });
});
