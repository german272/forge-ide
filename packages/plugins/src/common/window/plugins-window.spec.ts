import * as assert from 'assert';
import { aboutLines, electronVersionFromUserAgent, theiaVersionFrom } from './about-versions.js';
import { checkEngine, comparePluginVersions, parseApiVersion, pickRegistryVersion, requiredApiVersion } from './engine-compat.js';
import { isPluginId, missingRecommendations, parseExtensionsJson, stripJsonc, unannouncedRecommendations } from './extensions-json.js';
import { buildInstalledRows, InstalledPluginInfo, nextPluginRow, parsePluginQuery, queryText } from './plugin-list.js';
import { isVsixDrop, parseInstallVsixArg, parseOpenArgs, vsixManifestFromPackageJson } from './plugins-window-protocol.js';
import { findUnsupportedExtensions, UNSUPPORTED_EXTENSIONS, unsupportedExtensionById } from './unsupported-extensions.js';

const SUPPORTED = '1.144.0';

describe('plugins window', () => {

    describe('engines.vscode compatibility', () => {

        it('parses versions with wildcards and pre-release tags', () => {
            assert.deepStrictEqual(parseApiVersion('1.144.0'), { major: 1, minor: 144, patch: 0 });
            assert.deepStrictEqual(parseApiVersion('1.80.x'), { major: 1, minor: 80, patch: 0 });
            assert.deepStrictEqual(parseApiVersion('v1.80'), { major: 1, minor: 80, patch: 0 });
            assert.deepStrictEqual(parseApiVersion('1.90.0-insider'), { major: 1, minor: 90, patch: 0 });
            assert.strictEqual(parseApiVersion('latest'), undefined);
        });

        it('finds the minimum of a range', () => {
            const min = (engine: string | undefined): string | undefined => {
                const version = requiredApiVersion(engine);
                return version && `${version.major}.${version.minor}.${version.patch}`;
            };
            assert.strictEqual(min('^1.80.0'), '1.80.0');
            assert.strictEqual(min('~1.75.2'), '1.75.2');
            assert.strictEqual(min('>=1.70.0'), '1.70.0');
            assert.strictEqual(min('>=1.70.0 <2.0.0'), '1.70.0');
            assert.strictEqual(min('1.60.0 - 1.90.0'), '1.60.0');
            assert.strictEqual(min('^1.90.0 || ^1.70.0'), '1.70.0');
            assert.strictEqual(min('1.82.x'), '1.82.0');
            assert.strictEqual(min('^1.95.0-insider'), '1.95.0');
            assert.strictEqual(min('*'), undefined);
            assert.strictEqual(min(''), undefined);
            assert.strictEqual(min(undefined), undefined);
            assert.strictEqual(min('<1.50.0'), undefined);
            assert.strictEqual(min('^1.80.0 || *'), undefined);
        });

        it('flags plugins that need a newer API', () => {
            assert.deepStrictEqual(checkEngine('^1.80.0', SUPPORTED), { compatible: true, required: '1.80.0', supported: SUPPORTED });
            assert.strictEqual(checkEngine('^1.144.0', SUPPORTED).compatible, true);
            assert.deepStrictEqual(checkEngine('^1.145.0', SUPPORTED), { compatible: false, required: '1.145.0', supported: SUPPORTED });
            assert.strictEqual(checkEngine('^2.0.0', SUPPORTED).compatible, false);
            assert.strictEqual(checkEngine('*', SUPPORTED).compatible, true);
            assert.strictEqual(checkEngine(undefined, SUPPORTED).compatible, true);
            assert.strictEqual(checkEngine('garbage', SUPPORTED).compatible, true);
        });

        it('compares plugin versions', () => {
            assert.ok(comparePluginVersions('1.10.0', '1.9.9') > 0);
            assert.ok(comparePluginVersions('2.0.0', '2.0.0-beta.1') > 0);
            assert.ok(comparePluginVersions('2.0.0-beta.2', '2.0.0-beta.10') < 0);
            assert.strictEqual(comparePluginVersions('v1.2.3', '1.2.3'), 0);
            assert.ok(comparePluginVersions('1.2', '1.2.1') < 0);
        });

        it('picks the newest compatible registry version, else the newest flagged incompatible', () => {
            const versions = [
                { version: '3.0.0', engines: { vscode: '^1.150.0' } },
                { version: '2.5.0', engines: { vscode: '^1.120.0' } },
                { version: '2.0.0' }
            ];
            assert.deepStrictEqual(pickRegistryVersion('acme', versions, SUPPORTED), { version: '2.5.0', compatible: true });
            assert.deepStrictEqual(pickRegistryVersion('acme', [versions[0]], SUPPORTED), { version: '3.0.0', compatible: false, required: '1.150.0' });
            assert.strictEqual(pickRegistryVersion('acme', [], SUPPORTED), undefined);
            // VS Code's built-in extensions follow the VS Code version.
            const builtin = [{ version: '1.150.0' }, { version: '1.95.3' }];
            assert.deepStrictEqual(pickRegistryVersion('vscode', builtin, SUPPORTED), { version: '1.95.3', compatible: true });
        });
    });

    describe('extensions.json', () => {

        it('strips comments and trailing commas but keeps strings', () => {
            const text = '{\n // line\n "a": "http://x/*y*/", /* block */ "b": [1, 2,],\n}';
            assert.deepStrictEqual(JSON.parse(stripJsonc(text)), { a: 'http://x/*y*/', b: [1, 2] });
            assert.deepStrictEqual(JSON.parse(stripJsonc('{"q": "say \\"hi\\" //"}')), { q: 'say "hi" //' });
        });

        it('parses recommendations minus the unwanted ones', () => {
            const text = `{
                // See https://go.microsoft.com/fwlink/?LinkId=827846
                "recommendations": ["dbaeumer.vscode-eslint", "Esbenp.Prettier-VSCode", "esbenp.prettier-vscode", "not an id", 42, "ms-python.python",],
                "unwantedRecommendations": ["ms-python.python"]
            }`;
            assert.deepStrictEqual(parseExtensionsJson(text), {
                recommendations: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode'],
                unwanted: ['ms-python.python']
            });
        });

        it('reports a broken file and tolerates an empty one', () => {
            const broken = parseExtensionsJson('{ "recommendations": [ ');
            assert.deepStrictEqual(broken.recommendations, []);
            assert.ok(broken.error);
            assert.deepStrictEqual(parseExtensionsJson(''), { recommendations: [], unwanted: [] });
            assert.ok(parseExtensionsJson('[]').error);
        });

        it('lists missing and not yet announced recommendations', () => {
            assert.deepStrictEqual(missingRecommendations(['a.b', 'c.d', 'e.f'], ['A.B', 'e.f']), ['c.d']);
            assert.deepStrictEqual(unannouncedRecommendations(['a.b', 'c.d'], ['C.D']), ['a.b']);
            assert.ok(isPluginId('vscode.typescript-language-features'));
            assert.ok(!isPluginId('eslint'));
        });
    });

    describe('unsupported Microsoft extensions', () => {

        const names = (query: string): string[] => findUnsupportedExtensions(query).map(entry => entry.name);

        it('matches by id, name, alias and name prefix', () => {
            assert.deepStrictEqual(names('ms-python.vscode-pylance'), ['Pylance']);
            assert.deepStrictEqual(names('Pylance'), ['Pylance']);
            assert.deepStrictEqual(names('pyla'), ['Pylance']);
            assert.deepStrictEqual(names('C# Dev Kit'), ['C# Dev Kit']);
            assert.deepStrictEqual(names('remote ssh'), ['Remote - SSH']);
            assert.deepStrictEqual(names('remote containers'), ['Dev Containers']);
            assert.deepStrictEqual(names('ms-vsliveshare.vsliveshare'), ['Live Share']);
            assert.deepStrictEqual(names('github copilot chat'), ['GitHub Copilot']);
            assert.deepStrictEqual(names('copilot @recommended'), ['GitHub Copilot']);
        });

        it('does not match short or unrelated queries', () => {
            assert.deepStrictEqual(names('co'), []);
            assert.deepStrictEqual(names('python'), []);
            assert.deepStrictEqual(names('eslint'), []);
            assert.deepStrictEqual(names(''), []);
        });

        it('has an open alternative for every entry', () => {
            assert.strictEqual(UNSUPPORTED_EXTENSIONS.length, 6);
            for (const entry of UNSUPPORTED_EXTENSIONS) {
                assert.ok(entry.alternatives.length > 0, entry.name);
                for (const alternative of entry.alternatives) {
                    assert.ok(alternative.id || alternative.url, alternative.name);
                    assert.ok(!alternative.id || isPluginId(alternative.id), alternative.name);
                }
            }
            assert.strictEqual(unsupportedExtensionById('GitHub.Copilot-Chat')?.name, 'GitHub Copilot');
            assert.strictEqual(unsupportedExtensionById('dbaeumer.vscode-eslint'), undefined);
        });
    });

    describe('Installed tab rows', () => {

        const plugin = (id: string, overrides: Partial<InstalledPluginInfo> = {}): InstalledPluginInfo => ({
            id, version: '1.0.0', displayName: id.split('.')[1], description: '', publisher: id.split('.')[0],
            builtin: false, disabledGlobally: false, disabledForProject: false, ...overrides
        });
        const installed = [
            plugin('vscode.typescript', { builtin: true, displayName: 'TypeScript' }),
            plugin('acme.zeta', { displayName: 'Zeta', description: 'Formatter' }),
            plugin('acme.alpha', { displayName: 'Alpha', disabledGlobally: true }),
            plugin('acme.beta', { displayName: 'Beta', disabledForProject: true })
        ];
        const recommended = [{ id: 'acme.zeta' }, { id: 'acme.recommended', displayName: 'Recommended One' }];
        const summary = (query: string): string[] => buildInstalledRows(installed, recommended, query)
            .map(row => row.kind === 'group' ? `[${row.label} ${row.count}]` : row.id);

        it('groups and sorts', () => {
            assert.deepStrictEqual(summary(''), [
                '[Enabled 2]', 'vscode.typescript', 'acme.zeta',
                '[Disabled 1]', 'acme.alpha',
                '[Disabled for This Project 1]', 'acme.beta',
                '[Recommended 1]', 'acme.recommended'
            ]);
        });

        it('filters by text and @ filters', () => {
            assert.deepStrictEqual(summary('format'), ['[Enabled 1]', 'acme.zeta']);
            assert.deepStrictEqual(summary('@recommended'), ['[Recommended 1]', 'acme.recommended']);
            assert.deepStrictEqual(summary('@builtin'), ['[Enabled 1]', 'vscode.typescript']);
            assert.deepStrictEqual(summary('@disabled'), ['[Disabled 1]', 'acme.alpha', '[Disabled for This Project 1]', 'acme.beta']);
            assert.deepStrictEqual(summary('nothing-matches'), []);
            assert.deepStrictEqual(parsePluginQuery('  ESLint  @Builtin @unknown').words, ['eslint']);
            assert.strictEqual(queryText('@recommended prettier'), 'prettier');
        });

        it('skips group headers when moving the selection', () => {
            const rows = buildInstalledRows(installed, recommended, '');
            assert.strictEqual(nextPluginRow(rows, 2, 1), 4);
            assert.strictEqual(nextPluginRow(rows, 4, -1), 2);
            assert.strictEqual(nextPluginRow(rows, 1, -1), -1);
            assert.strictEqual(nextPluginRow(rows, rows.length - 1, 1), -1);
        });
    });

    describe('arguments and manifests', () => {

        it('parses the open and install arguments', () => {
            assert.deepStrictEqual(parseOpenArgs({ tab: 'marketplace', query: 'eslint' }), { tab: 'marketplace', query: 'eslint' });
            assert.deepStrictEqual(parseOpenArgs({ tab: 'other', node: {} }), {});
            assert.deepStrictEqual(parseOpenArgs(undefined), {});
            assert.deepStrictEqual(parseInstallVsixArg('/tmp/a.vsix'), { path: '/tmp/a.vsix', interactive: false });
            assert.deepStrictEqual(parseInstallVsixArg({ path: '/tmp/a.vsix', interactive: true }), { path: '/tmp/a.vsix', interactive: true });
            assert.strictEqual(parseInstallVsixArg(''), undefined);
            assert.strictEqual(parseInstallVsixArg({ id: 'x' }), undefined);
        });

        it('reads the manifest of a vsix', () => {
            assert.deepStrictEqual(vsixManifestFromPackageJson({
                name: 'Hello', publisher: 'Forge-Fixture', version: '1.0.0', displayName: 'Hello', engines: { vscode: '^1.80.0' }
            }), { id: 'forge-fixture.hello', publisher: 'Forge-Fixture', name: 'Hello', version: '1.0.0', displayName: 'Hello', engine: '^1.80.0' });
            assert.strictEqual(vsixManifestFromPackageJson({ name: 'x' }), undefined);
            assert.strictEqual(vsixManifestFromPackageJson('x'), undefined);
            assert.strictEqual(vsixManifestFromPackageJson({ name: 'x', version: '1' })?.id, 'undefined.x');
        });

        it('recognizes vsix-only drops', () => {
            assert.ok(isVsixDrop(['a.vsix', 'B.VSIX']));
            assert.ok(!isVsixDrop(['a.vsix', 'b.txt']));
            assert.ok(!isVsixDrop([]));
        });
    });

    describe('About', () => {

        it('collects the versions', () => {
            const ua = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0 Electron/45.4.1 Safari/537.36';
            assert.strictEqual(electronVersionFromUserAgent(ua), '45.4.1');
            assert.strictEqual(electronVersionFromUserAgent('Mozilla/5.0 Chrome/140'), undefined);
            assert.strictEqual(theiaVersionFrom([{ name: '@theia/editor', version: '1' }, { name: '@theia/core', version: '1.77.1' }]), '1.77.1');
            assert.deepStrictEqual(aboutLines({ forge: '0.1.0', electron: '45.4.1', vscodeApi: '1.144.0' }).map(line => `${line.label}: ${line.value}`),
                ['Forge IDE: 0.1.0', 'Electron: 45.4.1', 'VS Code API: 1.144.0']);
        });
    });
});
