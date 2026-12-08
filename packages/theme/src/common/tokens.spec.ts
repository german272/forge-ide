import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { COLOR_TOKEN_NAMES, COLOR_TOKENS, SIZE_TOKENS, colorId, cssVar, theiaCssVar } from './tokens.js';
import { FORGE_DARK, FORGE_LIGHT, FORGE_PALETTES } from './palettes.js';

/** packages/theme/lib/common → packages/theme/src/browser/style/tokens.css */
const TOKENS_CSS = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'browser', 'style', 'tokens.css'), 'utf8');

const HEX = /^#[0-9A-F]{6}([0-9A-F]{2})?$/;

describe('theme tokens', () => {
    it('keeps the public contract used by other packages', () => {
        for (const name of ['bg', 'bg-panel', 'border', 'text', 'text-muted', 'accent', 'success', 'warning', 'error'] as const) {
            assert.ok(COLOR_TOKEN_NAMES.includes(name), `missing colour token ${name}`);
        }
        for (const name of ['header-height', 'statusbar-height', 'stripe-width', 'row-height', 'radius', 'radius-popup',
            'font-ui', 'font-code', 'font-size', 'anim-panel', 'anim-hover', 'focus-ring'] as const) {
            assert.ok(name in SIZE_TOKENS, `missing size token ${name}`);
        }
    });

    it('has unique names and a spec with defaults for every colour token', () => {
        assert.strictEqual(new Set(COLOR_TOKEN_NAMES).size, COLOR_TOKEN_NAMES.length);
        for (const name of COLOR_TOKEN_NAMES) {
            assert.ok(COLOR_TOKENS[name].description, name);
            assert.ok(COLOR_TOKENS[name].defaults, name);
        }
    });

    it('maps token names to Theia colour ids and CSS variables', () => {
        assert.strictEqual(colorId('bg-panel'), 'forge.bg.panel');
        assert.strictEqual(cssVar('bg-panel'), '--forge-bg-panel');
        assert.strictEqual(theiaCssVar('bg-panel'), '--theia-forge-bg-panel');
        assert.strictEqual(cssVar('header-height'), '--forge-header-height');
    });

    it('tokens.css aliases every colour token to its Theia colour with the Forge Dark fallback', () => {
        for (const name of COLOR_TOKEN_NAMES) {
            const line = `${cssVar(name)}: var(${theiaCssVar(name)}, ${FORGE_DARK.tokens[name]});`;
            assert.ok(TOKENS_CSS.includes(line), `tokens.css lacks: ${line}`);
        }
    });

    it('tokens.css defines every size token with its value', () => {
        for (const [name, value] of Object.entries(SIZE_TOKENS)) {
            const line = `--forge-${name}: ${value};`;
            assert.ok(TOKENS_CSS.includes(line), `tokens.css lacks: ${line}`);
        }
    });

    it('every palette defines every token as upper-case hex', () => {
        for (const palette of FORGE_PALETTES) {
            for (const name of COLOR_TOKEN_NAMES) {
                assert.match(palette.tokens[name], HEX, `${palette.id} ${name}`);
            }
        }
    });

    it('uses the values from the spec token table', () => {
        const spec: Record<string, [string, string]> = {
            'bg': ['#141518', '#FFFFFF'],
            'bg-panel': ['#1C1D20', '#F7F8FA'],
            'border': ['#2C2E33', '#EBECF0'],
            'text': ['#DFE1E5', '#1E1F22'],
            'text-muted': ['#9DA0A8', '#6C707E'],
            'accent': ['#3574F0', '#3574F0'],
            'success': ['#5FAD65', '#208A3C'],
            'warning': ['#E0B252', '#C27D04'],
            'error': ['#E06C75', '#DB3B4B']
        };
        for (const [name, [dark, light]] of Object.entries(spec)) {
            assert.strictEqual(FORGE_DARK.tokens[name as keyof typeof FORGE_DARK.tokens], dark, `dark ${name}`);
            assert.strictEqual(FORGE_LIGHT.tokens[name as keyof typeof FORGE_LIGHT.tokens], light, `light ${name}`);
        }
    });
});
