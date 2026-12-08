import * as assert from 'node:assert';
import { backendCompileCacheEnv, compileCacheDir, inheritedCompileCacheKeys } from './compile-cache.js';

describe('compile-cache', () => {

    it('lives in the macOS cache folder unless overridden or switched off', () => {
        assert.strictEqual(compileCacheDir({}, '/Users/me/'), '/Users/me/Library/Caches/Forge IDE/compile-cache');
        assert.strictEqual(compileCacheDir({ FORGE_COMPILE_CACHE_DIR: '/tmp/cc' }, '/Users/me'), '/tmp/cc');
        assert.strictEqual(compileCacheDir({ FORGE_COMPILE_CACHE: '0' }, '/Users/me'), undefined);
    });

    it('hands the folder to the backend with an ownership marker', () => {
        assert.deepStrictEqual(backendCompileCacheEnv({}, '/c'), { NODE_COMPILE_CACHE: '/c', FORGE_NODE_COMPILE_CACHE_OWNED: '1' });
        assert.deepStrictEqual(backendCompileCacheEnv({}, undefined), {});
    });

    it('leaves a NODE_COMPILE_CACHE of the user alone', () => {
        assert.deepStrictEqual(backendCompileCacheEnv({ NODE_COMPILE_CACHE: '/mine' }, '/c'), {});
        assert.deepStrictEqual(inheritedCompileCacheKeys({ NODE_COMPILE_CACHE: '/mine' }), []);
    });

    it('removes only a cache Forge set', () => {
        assert.deepStrictEqual(inheritedCompileCacheKeys({ NODE_COMPILE_CACHE: '/c', FORGE_NODE_COMPILE_CACHE_OWNED: '1' }),
            ['NODE_COMPILE_CACHE', 'FORGE_NODE_COMPILE_CACHE_OWNED']);
    });
});
