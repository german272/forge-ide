import * as assert from 'assert';
import { bundleOfExecutable, DEFAULT_API_BASE, resolveInstallTarget, resolveUpdateConfig, stagingDirFor } from './update-config.js';

describe('update config', () => {

    const pkg = (github: string, version = '1.2.3'): unknown => ({ version, forge: { updates: { github } } });

    it('is disabled with a reason when no repository is configured', () => {
        const config = resolveUpdateConfig(pkg(''), {}, 'darwin');
        assert.strictEqual(config.repository, undefined);
        assert.match(config.disabledReason ?? '', /not configured/);
        assert.strictEqual(config.currentVersion, '1.2.3');
        assert.match(resolveUpdateConfig({}, {}, 'darwin').disabledReason ?? '', /not configured/);
    });

    it('reads the repository from package.json, env overrides it', () => {
        assert.deepStrictEqual(resolveUpdateConfig(pkg('me/forge'), {}, 'darwin'), { repository: 'me/forge', apiBase: DEFAULT_API_BASE, currentVersion: '1.2.3' });
        const overridden = resolveUpdateConfig(pkg(''), { FORGE_UPDATE_REPOSITORY: 'test/repo', FORGE_UPDATE_API_BASE: 'http://127.0.0.1:4567' }, 'darwin');
        assert.deepStrictEqual(overridden, { repository: 'test/repo', apiBase: 'http://127.0.0.1:4567', currentVersion: '1.2.3' });
    });

    it('rejects bad repositories, bad API addresses and other platforms', () => {
        assert.match(resolveUpdateConfig(pkg('not a repo'), {}, 'darwin').disabledReason ?? '', /misconfigured/);
        assert.match(resolveUpdateConfig(pkg('a/b'), { FORGE_UPDATE_API_BASE: 'ftp://x' }, 'darwin').disabledReason ?? '', /invalid API/);
        assert.match(resolveUpdateConfig(pkg('a/b'), {}, 'linux').disabledReason ?? '', /macOS only/);
    });

    it('finds the bundle of a packaged executable', () => {
        assert.strictEqual(bundleOfExecutable('/Applications/Forge IDE.app/Contents/MacOS/Forge IDE'), '/Applications/Forge IDE.app');
        assert.strictEqual(bundleOfExecutable('/usr/local/bin/electron'), undefined);
    });

    it('resolves the install target', () => {
        const exe = '/Applications/Forge IDE.app/Contents/MacOS/Forge IDE';
        assert.deepStrictEqual(resolveInstallTarget(true, exe, {}), { target: '/Applications/Forge IDE.app' });
        assert.match(resolveInstallTarget(false, '/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', {}).blockedReason ?? '', /development build/);
        assert.deepStrictEqual(resolveInstallTarget(false, '/x', { FORGE_UPDATE_TEST_TARGET_APP: '/tmp/t/Forge IDE.app' }), { target: '/tmp/t/Forge IDE.app' });
        assert.ok(resolveInstallTarget(false, '/x', { FORGE_UPDATE_TEST_TARGET_APP: 'relative.app' }).blockedReason);
        const translocated = resolveInstallTarget(true, '/private/var/folders/x/AppTranslocation/ABC/d/Forge IDE.app/Contents/MacOS/Forge IDE', {});
        assert.match(translocated.blockedReason ?? '', /Applications folder/);
        assert.match(resolveInstallTarget(true, '/Volumes/Forge IDE/Forge IDE.app/Contents/MacOS/Forge IDE', {}).blockedReason ?? '', /Applications folder/);
    });

    it('stages next to the bundle', () => {
        assert.strictEqual(stagingDirFor('/Applications/Forge IDE.app', '/u'), '/Applications/.Forge IDE.update');
        assert.strictEqual(stagingDirFor(undefined, '/u'), '/u/forge-update');
    });
});
