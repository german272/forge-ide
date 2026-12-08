import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DependencyService } from './dependency-service.js';

describe('DependencyService', () => {
    let root: string;
    let service: DependencyService;
    let changes: string[];

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-deps-')));
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { left: '1', '@scope/ui': '1' }, devDependencies: { tool: '1' } }));
        changes = [];
        service = new DependencyService(changed => changes.push(changed), 50);
    });

    afterEach(() => {
        service.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });

    const install = (...names: string[]) => {
        for (const name of names) {
            fs.mkdirSync(path.join(root, 'node_modules', ...name.split('/')), { recursive: true });
        }
    };
    const waitFor = async (check: () => boolean, ms = 3000) => {
        const end = Date.now() + ms;
        while (!check() && Date.now() < end) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    };

    it('reports missing, incomplete and installed from the top of node_modules', async () => {
        assert.strictEqual((await service.check(root)).state, 'missing');
        install('left', '@scope/other');
        const incomplete = await service.check(root);
        assert.strictEqual(incomplete.state, 'incomplete');
        assert.deepStrictEqual(incomplete.missing, ['@scope/ui', 'tool']);
        install('@scope/ui', 'tool');
        assert.strictEqual((await service.check(root)).state, 'installed');
    });

    it('notices node_modules appearing and packages being added', async () => {
        await service.check(root);
        install('left');
        await waitFor(() => changes.length > 0);
        assert.deepStrictEqual(changes, [root]);
        changes.length = 0;
        // node_modules is watched now as well.
        await new Promise(resolve => setTimeout(resolve, 100));
        install('tool');
        await waitFor(() => changes.length > 0);
        assert.deepStrictEqual(changes, [root]);
    });

    it('treats a folder without package.json as nothing to install', async () => {
        fs.rmSync(path.join(root, 'package.json'));
        assert.strictEqual((await service.check(root)).state, 'none');
    });
});
