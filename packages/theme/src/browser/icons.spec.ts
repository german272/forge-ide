import * as assert from 'assert';
import * as fs from 'fs';
import { FORGE_ICON_NAMES, forgeIconDataUri, forgeIconsCss, forgeIconSvg, isForgeIconName } from './icons.js';
import { ICONS_CSS_PATH } from '../scripts/generate-icons-css.js';

describe('Forge icons', () => {
    it('provides the icon set other packages rely on', () => {
        const contract = ['project', 'commit', 'structure', 'terminal', 'problems', 'git-log', 'branch', 'run', 'debug', 'stop',
            'search', 'settings', 'plus', 'close', 'chevron-down', 'chevron-right', 'more', 'notifications', 'find', 'menu',
            'minimize', 'maximize', 'pull', 'fetch'];
        for (const name of contract) {
            assert.ok(isForgeIconName(name), `missing icon ${name}`);
        }
        assert.strictEqual(new Set(FORGE_ICON_NAMES).size, FORGE_ICON_NAMES.length);
        assert.ok(!isForgeIconName('nope'));
    });

    it('renders every icon as a 16px currentColor SVG with valid path data', () => {
        for (const name of FORGE_ICON_NAMES) {
            const svg = forgeIconSvg(name);
            assert.match(svg, /^<svg [^>]*width="16" height="16" viewBox="0 0 16 16"[^>]*>(<path [^>]+\/>)+<\/svg>$/, name);
            assert.ok(svg.includes('currentColor'), name);
            for (const [, d] of svg.matchAll(/ d="([^"]*)"/g)) {
                assert.match(d, /^[Mm][0-9MmLlHhVvCcSsQqTtAaZz.,\s-]+$/, `${name}: ${d}`);
                assert.ok(!d.includes('NaN') && !d.includes('undefined'), name);
            }
        }
        assert.ok(forgeIconSvg('run', 20).includes('width="20"'));
    });

    it('encodes mask data URIs', () => {
        const uri = forgeIconDataUri('close');
        assert.ok(uri.startsWith('data:image/svg+xml,%3Csvg'));
        assert.ok(!/[<>"#\s]/.test(uri.slice('data:image/svg+xml,'.length)));
    });

    it('style/icons.css is up to date (run `yarn --cwd packages/theme generate:icons` after changing icons.ts)', () => {
        const css = forgeIconsCss();
        for (const name of FORGE_ICON_NAMES) {
            assert.ok(css.includes(`.forge-icon-${name} {`), name);
        }
        assert.strictEqual(fs.readFileSync(ICONS_CSS_PATH, 'utf8'), css);
    });
});
