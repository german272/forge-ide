import * as assert from 'assert';
import { compareSemver, isNewerVersion, parseSemver, SemVer } from './semver.js';

function v(text: string): SemVer {
    const parsed = parseSemver(text);
    assert.ok(parsed, `unparsable ${text}`);
    return parsed;
}

describe('semver', () => {

    it('parses releases, prereleases, a leading v and build metadata', () => {
        assert.deepStrictEqual(parseSemver('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [] });
        assert.deepStrictEqual(parseSemver('v10.0.1-rc.2+sha.abc'), { major: 10, minor: 0, patch: 1, prerelease: ['rc', '2'] });
        assert.deepStrictEqual(parseSemver(' 0.0.2 '), { major: 0, minor: 0, patch: 2, prerelease: [] });
    });

    it('rejects malformed versions', () => {
        for (const bad of ['', '1', '1.2', '1.2.3.4', '01.2.3', '1.2.x', '1.2.3-', '1.2.3-a..b', 'latest']) {
            assert.strictEqual(parseSemver(bad), undefined, bad);
        }
    });

    it('orders by major, minor, patch numerically', () => {
        assert.strictEqual(compareSemver(v('1.10.0'), v('1.9.9')), 1);
        assert.strictEqual(compareSemver(v('0.0.1'), v('0.0.2')), -1);
        assert.strictEqual(compareSemver(v('2.0.0'), v('2.0.0')), 0);
        assert.strictEqual(compareSemver(v('2.0.0+a'), v('2.0.0+b')), 0);
    });

    it('follows the SemVer pre-release precedence example', () => {
        const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
        for (let i = 0; i + 1 < ordered.length; i++) {
            assert.strictEqual(compareSemver(v(ordered[i]), v(ordered[i + 1])), -1, `${ordered[i]} < ${ordered[i + 1]}`);
            assert.strictEqual(compareSemver(v(ordered[i + 1]), v(ordered[i])), 1, `${ordered[i + 1]} > ${ordered[i]}`);
        }
    });

    it('isNewerVersion', () => {
        assert.strictEqual(isNewerVersion('0.0.2', '0.0.1'), true);
        assert.strictEqual(isNewerVersion('0.0.1', '0.0.1'), false);
        assert.strictEqual(isNewerVersion('0.0.1', '0.0.2'), false);
        assert.strictEqual(isNewerVersion('1.0.0', '1.0.0-rc.1'), true);
        assert.strictEqual(isNewerVersion('1.0.0-rc.1', '1.0.0'), false);
        assert.strictEqual(isNewerVersion('garbage', '1.0.0'), false);
        assert.strictEqual(isNewerVersion('1.0.0', 'dev'), true);
    });
});
