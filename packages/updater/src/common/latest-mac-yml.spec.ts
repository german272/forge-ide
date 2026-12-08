import * as assert from 'assert';
import { LatestMacInfo, LatestMacYmlError, parseLatestMacYml, serializeLatestMacYml } from './latest-mac-yml.js';

/** What electron-builder 26 writes for a two-arch mac build (zip + dmg each). */
const ELECTRON_BUILDER_OUTPUT = `version: 0.0.2
files:
  - url: Forge-IDE-0.0.2-mac-arm64.zip
    sha512: c2hhNTEyLWFybTY0LXppcA==
    size: 145678901
  - url: Forge-IDE-0.0.2-mac-arm64.dmg
    sha512: c2hhNTEyLWFybTY0LWRtZw==
    size: 150000000
  - url: Forge-IDE-0.0.2-mac-x64.zip
    sha512: c2hhNTEyLXg2NC16aXA=
    size: 155000000
    blockMapSize: 160000
path: Forge-IDE-0.0.2-mac-arm64.zip
sha512: c2hhNTEyLWFybTY0LXppcA==
releaseDate: '2026-12-08T10:11:12.345Z'
`;

describe('latest-mac.yml', () => {

    it('parses electron-builder output', () => {
        const info = parseLatestMacYml(ELECTRON_BUILDER_OUTPUT);
        assert.strictEqual(info.version, '0.0.2');
        assert.strictEqual(info.files.length, 3);
        assert.deepStrictEqual(info.files[0], { url: 'Forge-IDE-0.0.2-mac-arm64.zip', sha512: 'c2hhNTEyLWFybTY0LXppcA==', size: 145678901 });
        assert.deepStrictEqual(info.files[2], { url: 'Forge-IDE-0.0.2-mac-x64.zip', sha512: 'c2hhNTEyLXg2NC16aXA=', size: 155000000 });
        assert.strictEqual(info.path, 'Forge-IDE-0.0.2-mac-arm64.zip');
        assert.strictEqual(info.sha512, 'c2hhNTEyLWFybTY0LXppcA==');
        assert.strictEqual(info.releaseDate, '2026-12-08T10:11:12.345Z');
    });

    it('accepts quotes, CRLF, comments, a document marker and unknown keys', () => {
        const text = '---\r\n# feed\r\nversion: "1.0.0-rc.1"\r\nfiles:\r\n  -\r\n    url: \'a b.zip\'\r\n    sha512: "abc="\r\n    size: \'12\'\r\n    unknown: 1\r\nstagingPercentage: 50\r\n';
        const info = parseLatestMacYml(text);
        assert.strictEqual(info.version, '1.0.0-rc.1');
        assert.deepStrictEqual(info.files, [{ url: 'a b.zip', sha512: 'abc=', size: 12 }]);
    });

    it('falls back to the top-level path and sha512', () => {
        const info = parseLatestMacYml('version: 1.0.0\npath: app.zip\nsha512: xyz=\n');
        assert.deepStrictEqual(info.files, [{ url: 'app.zip', sha512: 'xyz=' }]);
    });

    it('rejects broken feeds', () => {
        const broken = [
            'files:\n  - url: a.zip\n    sha512: x\n',
            'version: 1.0.0\n',
            'version: 1.0.0\nfiles:\n  - url: a.zip\n',
            'version: 1.0.0\nfiles:\n  - url: a.zip\n    sha512: x\n    size: big\n',
            'version: 1.0.0\nfiles:\n    sha512: x\n',
            'just text\n'
        ];
        for (const text of broken) {
            assert.throws(() => parseLatestMacYml(text), LatestMacYmlError, text);
        }
    });

    it('round-trips through serializeLatestMacYml', () => {
        const info: LatestMacInfo = {
            version: '3.1.4',
            files: [{ url: 'Forge-IDE-3.1.4-mac-arm64.zip', sha512: 'a+b/c==', size: 10 }, { url: 'x.dmg', sha512: 'd==' }],
            path: 'Forge-IDE-3.1.4-mac-arm64.zip',
            sha512: 'a+b/c==',
            releaseDate: '2026-01-01T00:00:00.000Z'
        };
        assert.deepStrictEqual(parseLatestMacYml(serializeLatestMacYml(info)), info);
    });
});
