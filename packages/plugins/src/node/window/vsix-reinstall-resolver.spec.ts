import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FileUri } from '@theia/core/lib/node';
import { ArchiveExtractorImpl } from '@theia/filesystem/lib/node/archive/archive-extractor';
import { PluginDeployerResolverContextImpl } from '@theia/plugin-ext/lib/main/node/plugin-deployer-resolver-context-impl';
import { VsixReinstallResolver } from './vsix-reinstall-resolver.js';

describe('VsixReinstallResolver', () => {
    let root: string;
    let deployed: string;
    let resolver: VsixReinstallResolver;

    function vsix(name: string, version: string, readme: string): string {
        const source = path.join(root, `src-${name}-${version}-${readme}`);
        fs.mkdirSync(path.join(source, 'extension'), { recursive: true });
        fs.writeFileSync(path.join(source, 'extension', 'package.json'),
            JSON.stringify({ name, publisher: 'forge-test', version, engines: { vscode: '^1.80.0' } }));
        fs.writeFileSync(path.join(source, 'extension', 'README.md'), readme);
        const file = path.join(root, `${name}-${version}-${readme}.vsix`);
        execFileSync('zip', ['-qr', file, 'extension'], { cwd: source });
        return file;
    }

    async function install(file: string): Promise<string[]> {
        const context = new PluginDeployerResolverContextImpl(resolver, `local-file:${file}`);
        await resolver.resolve(context);
        return context.getPlugins().map(entry => entry.path());
    }

    const readme = (dir: string) => fs.readFileSync(path.join(dir, 'extension', 'README.md'), 'utf8');
    const entries = () => fs.readdirSync(deployed).sort();

    beforeEach(() => {
        root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-vsix-reinstall-')));
        deployed = path.join(root, 'deployedPlugins');
        resolver = new VsixReinstallResolver();
        const quiet = { info: async () => undefined, warn: async () => undefined, error: async () => undefined };
        Object.assign(resolver, {
            environment: { getDeploymentDirUri: async () => FileUri.create(deployed) },
            archiveExtractor: new ArchiveExtractorImpl(),
            logger: quiet
        });
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('replaces an installed identical version in place instead of failing', async function (): Promise<void> {
        this.timeout(20_000);
        const [first] = await install(vsix('lldb', '1.12.3', 'universal'));
        assert.strictEqual(readme(first), 'universal');

        const [second] = await install(vsix('lldb', '1.12.3', 'darwin-arm64'));
        assert.strictEqual(second, first, 'same deployment dir');
        assert.strictEqual(readme(second), 'darwin-arm64');
        // The replaced copy is removed in the background.
        for (let i = 0; i < 50 && entries().length > 1; i++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.deepStrictEqual(entries(), [path.basename(first)]);
    });

    it('deploys other versions next to each other', async function (): Promise<void> {
        this.timeout(20_000);
        const [one] = await install(vsix('lldb', '1.12.2', 'old'));
        const [two] = await install(vsix('lldb', '1.12.3', 'new'));
        assert.notStrictEqual(one, two);
        assert.strictEqual(readme(one), 'old');
        assert.strictEqual(readme(two), 'new');
    });
});
