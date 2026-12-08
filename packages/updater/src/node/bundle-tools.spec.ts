import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BundleToolError, bundleVersion, unpackAppZip, verifyCodeSignature } from './bundle-tools.js';
import { createFakeAppBundle, zipAppBundle } from './fake-app-bundle.js';

describe('bundle tools (ditto, codesign)', function () {
    this.timeout(30_000);

    let dir: string;

    before(function () {
        if (process.platform !== 'darwin') {
            this.skip();
        }
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-updater-bundle-')));
    });

    after(() => {
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('unpacks a zipped signed bundle that still verifies', async () => {
        const app = createFakeAppBundle(path.join(dir, 'src'), { version: '2.0.0' });
        const zip = zipAppBundle(app, path.join(dir, 'Forge-IDE-2.0.0-mac-arm64.zip'));
        const unpacked = await unpackAppZip(zip, path.join(dir, 'out'));
        assert.strictEqual(unpacked, path.join(dir, 'out', 'Forge IDE.app'));
        await verifyCodeSignature(unpacked);
        assert.strictEqual(await bundleVersion(unpacked), '2.0.0');
    });

    it('rejects a modified bundle', async () => {
        const app = createFakeAppBundle(path.join(dir, 'tampered'), { version: '2.0.0' });
        fs.appendFileSync(path.join(app, 'Contents', 'MacOS', 'forge-fake'), 'echo injected\n');
        await assert.rejects(verifyCodeSignature(app), BundleToolError);
    });

    it('rejects an unsigned bundle', async () => {
        const app = createFakeAppBundle(path.join(dir, 'unsigned'), { version: '2.0.0', sign: false });
        await assert.rejects(verifyCodeSignature(app), BundleToolError);
    });

    it('rejects an archive without an app and a corrupt archive', async () => {
        const plain = path.join(dir, 'plain');
        fs.mkdirSync(plain);
        fs.writeFileSync(path.join(plain, 'readme.txt'), 'x');
        const zip = zipAppBundle(plain, path.join(dir, 'plain.zip'));
        await assert.rejects(unpackAppZip(zip, path.join(dir, 'plain-out')), /no \.app/);
        const corrupt = path.join(dir, 'corrupt.zip');
        fs.writeFileSync(corrupt, 'not a zip');
        await assert.rejects(unpackAppZip(corrupt, path.join(dir, 'corrupt-out')), BundleToolError);
    });
});
