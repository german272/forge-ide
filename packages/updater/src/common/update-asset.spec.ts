import * as assert from 'assert';
import type { UpdateFileInfo } from './latest-mac-yml.js';
import { findReleaseAsset, isValidRepository, latestReleaseUrl, parseGitHubRelease, selectUpdateFile } from './update-asset.js';

const file = (url: string): UpdateFileInfo => ({ url, sha512: 'x' });

describe('update asset selection', () => {

    const twoArch = [
        file('Forge-IDE-1.0.0-mac-arm64.dmg'),
        file('Forge-IDE-1.0.0-mac-arm64.zip'),
        file('Forge-IDE-1.0.0-mac-x64.dmg'),
        file('Forge-IDE-1.0.0-mac-x64.zip')
    ];

    it('picks the zip of the running arch, never a dmg', () => {
        assert.strictEqual(selectUpdateFile(twoArch, 'arm64')?.url, 'Forge-IDE-1.0.0-mac-arm64.zip');
        assert.strictEqual(selectUpdateFile(twoArch, 'x64')?.url, 'Forge-IDE-1.0.0-mac-x64.zip');
        assert.strictEqual(selectUpdateFile([file('Forge-IDE-1.0.0-mac-arm64.dmg')], 'arm64'), undefined);
    });

    it('falls back to universal, and to an unmarked zip for x64 only', () => {
        const universal = [file('Forge-IDE-1.0.0-mac-universal.zip'), file('Forge-IDE-1.0.0-mac-x64.zip')];
        assert.strictEqual(selectUpdateFile(universal, 'arm64')?.url, 'Forge-IDE-1.0.0-mac-universal.zip');
        const unmarked = [file('Forge IDE-1.0.0-mac.zip'), file('Forge IDE-1.0.0-arm64-mac.zip')];
        assert.strictEqual(selectUpdateFile(unmarked, 'x64')?.url, 'Forge IDE-1.0.0-mac.zip');
        assert.strictEqual(selectUpdateFile(unmarked, 'arm64')?.url, 'Forge IDE-1.0.0-arm64-mac.zip');
        assert.strictEqual(selectUpdateFile([file('Forge IDE-1.0.0-mac.zip')], 'arm64'), undefined);
        assert.strictEqual(selectUpdateFile(twoArch, 'ia32'), undefined);
    });

    it('parses GitHub release JSON and finds assets by name', () => {
        const release = parseGitHubRelease({
            tag_name: 'v1.0.0', html_url: 'https://github.com/o/r/releases/tag/v1.0.0', body: 'Notes', extra: 1,
            assets: [
                { name: 'latest-mac.yml', browser_download_url: 'https://x/latest-mac.yml', size: 400 },
                { name: 'Forge.IDE-1.0.0-mac.zip', browser_download_url: 'https://x/Forge.IDE-1.0.0-mac.zip' },
                { name: 42 }
            ]
        });
        assert.strictEqual(release.tagName, 'v1.0.0');
        assert.strictEqual(release.body, 'Notes');
        assert.strictEqual(release.assets.length, 2);
        assert.strictEqual(findReleaseAsset(release, 'latest-mac.yml')?.size, 400);
        assert.strictEqual(findReleaseAsset(release, file('Forge IDE-1.0.0-mac.zip'))?.browserDownloadUrl, 'https://x/Forge.IDE-1.0.0-mac.zip');
        assert.strictEqual(findReleaseAsset(release, 'missing.zip'), undefined);
        assert.throws(() => parseGitHubRelease({ message: 'Not Found' }));
        assert.throws(() => parseGitHubRelease(undefined));
    });

    it('validates repositories and builds the API URL', () => {
        assert.ok(isValidRepository('owner/forge-ide'));
        assert.ok(isValidRepository('my-org/forge.ide_2'));
        for (const bad of ['', 'owner', 'owner/', '/name', 'a/b/c', 'owner/..', 'https://github.com/o/r', 'o r/n']) {
            assert.ok(!isValidRepository(bad), bad);
        }
        assert.strictEqual(latestReleaseUrl('https://api.github.com/', 'o/r'), 'https://api.github.com/repos/o/r/releases/latest');
        assert.strictEqual(latestReleaseUrl('http://127.0.0.1:5000', 'o/r'), 'http://127.0.0.1:5000/repos/o/r/releases/latest');
    });
});
