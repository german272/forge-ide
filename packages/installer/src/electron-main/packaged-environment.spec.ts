import * as assert from 'node:assert';
import { FALLBACK_LOCALE, builtinPluginsDir, cliLauncherPath, packagedEnvironment, posixLocale } from './packaged-environment.js';

const RESOURCES = '/Applications/Forge IDE.app/Contents/Resources';

describe('installer: packaged environment', () => {
    it('is a no-op in the development app', () => {
        assert.deepStrictEqual(packagedEnvironment({ isPackaged: false, resourcesPath: RESOURCES, env: {} }), {});
    });

    it('points THEIA_DEFAULT_PLUGINS at the bundled plugins', () => {
        const env = packagedEnvironment({ isPackaged: true, resourcesPath: RESOURCES, env: { LANG: 'en_US.UTF-8' } });
        assert.deepStrictEqual(env, { THEIA_DEFAULT_PLUGINS: `local-dir:${RESOURCES}/plugins` });
    });

    it('keeps THEIA_DEFAULT_PLUGINS set by the caller, even when empty (tests without plugins)', () => {
        assert.deepStrictEqual(packagedEnvironment({ isPackaged: true, resourcesPath: RESOURCES, env: { THEIA_DEFAULT_PLUGINS: '', LANG: 'C' } }), {});
        assert.deepStrictEqual(packagedEnvironment({ isPackaged: true, resourcesPath: RESOURCES, env: { THEIA_DEFAULT_PLUGINS: 'local-dir:/x', LANG: 'C' } }), {});
    });

    it('sets LANG from the system locale when the app got none (started from Finder)', () => {
        const env = packagedEnvironment({ isPackaged: true, resourcesPath: RESOURCES, env: { THEIA_DEFAULT_PLUGINS: '' }, systemLocale: 'ru-RU', localeExists: () => true });
        assert.deepStrictEqual(env, { LANG: 'ru_RU.UTF-8' });
    });

    it('falls back to en_US.UTF-8 for unknown or missing locales', () => {
        const base = { isPackaged: true, resourcesPath: RESOURCES, env: { THEIA_DEFAULT_PLUGINS: '' } };
        assert.strictEqual(packagedEnvironment({ ...base, systemLocale: 'xx-YY', localeExists: () => false }).LANG, FALLBACK_LOCALE);
        assert.strictEqual(packagedEnvironment({ ...base, systemLocale: 'en' }).LANG, FALLBACK_LOCALE);
        assert.strictEqual(packagedEnvironment(base).LANG, FALLBACK_LOCALE);
    });

    it('leaves the locale alone when LANG, LC_ALL or LC_CTYPE is set', () => {
        for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE']) {
            const env = packagedEnvironment({ isPackaged: true, resourcesPath: RESOURCES, env: { THEIA_DEFAULT_PLUGINS: '', [name]: 'de_DE.UTF-8' }, systemLocale: 'en-US' });
            assert.deepStrictEqual(env, {}, name);
        }
    });

    it('converts BCP 47 tags to POSIX locale names', () => {
        assert.strictEqual(posixLocale('en-US'), 'en_US.UTF-8');
        assert.strictEqual(posixLocale('pt_br'), 'pt_BR.UTF-8');
        assert.strictEqual(posixLocale('zh-Hans-CN'), undefined);
        assert.strictEqual(posixLocale('de'), undefined);
        assert.strictEqual(posixLocale(undefined), undefined);
    });

    it('knows the bundle layout', () => {
        assert.strictEqual(builtinPluginsDir(RESOURCES), `${RESOURCES}/plugins`);
        assert.strictEqual(cliLauncherPath(RESOURCES), `${RESOURCES}/bin/forge`);
    });
});
