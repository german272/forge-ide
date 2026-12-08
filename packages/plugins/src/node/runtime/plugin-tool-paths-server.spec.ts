import * as assert from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bundledRipgrep } from './plugin-tool-paths-server.js';

describe('bundledRipgrep', () => {
    let bundleDir: string;

    beforeEach(() => {
        bundleDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-tool-paths-')));
    });

    afterEach(() => {
        fs.rmSync(bundleDir, { recursive: true, force: true });
    });

    it('prefers the rg shipped next to the backend bundle (dev and packaged app)', () => {
        const rg = path.join(bundleDir, 'native', 'rg');
        fs.mkdirSync(path.dirname(rg));
        fs.writeFileSync(rg, '');
        assert.strictEqual(bundledRipgrep(bundleDir), rg);
    });

    it('falls back to @vscode/ripgrep resolved from the bundle folder', () => {
        const rg = path.join(bundleDir, 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg');
        fs.mkdirSync(path.dirname(rg), { recursive: true });
        fs.writeFileSync(path.join(bundleDir, 'node_modules', '@vscode', 'ripgrep', 'package.json'), '{"name":"@vscode/ripgrep"}');
        fs.writeFileSync(rg, '');
        assert.strictEqual(bundledRipgrep(bundleDir), rg);
    });

    it('returns undefined when no rg exists', () => {
        assert.strictEqual(bundledRipgrep(bundleDir, () => false), undefined);
    });
});
