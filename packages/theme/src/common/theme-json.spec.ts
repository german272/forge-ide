import * as assert from 'assert';
import { COLOR_TOKEN_NAMES, colorId } from './tokens.js';
import { FORGE_DARK, FORGE_PALETTES } from './palettes.js';
import { buildVsCodeTheme } from './theme-json.js';

const HEX = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
/** Monaco only accepts 6-digit hex for token colours and editor.foreground/background. */
const HEX6 = /^#[0-9A-Fa-f]{6}$/;

describe('Forge theme JSON', () => {
    for (const palette of FORGE_PALETTES) {
        describe(palette.label, () => {
            const theme = buildVsCodeTheme(palette);

            it('has a VS Code theme shape', () => {
                assert.strictEqual(theme.name, palette.label);
                assert.strictEqual(theme.type, palette.type);
                assert.ok(theme.tokenColors.length > 10);
            });

            it('sets every forge.* token colour from the palette', () => {
                for (const name of COLOR_TOKEN_NAMES) {
                    assert.strictEqual(theme.colors[colorId(name)], palette.tokens[name], name);
                }
            });

            it('uses only hex colours', () => {
                for (const [id, value] of Object.entries(theme.colors)) {
                    assert.match(value, HEX, id);
                }
                assert.match(theme.colors['editor.background'], HEX6);
                assert.match(theme.colors['editor.foreground'], HEX6);
            });

            it('drives the core workbench colours from the tokens', () => {
                assert.strictEqual(theme.colors['editor.background'], palette.tokens.bg);
                assert.strictEqual(theme.colors['sideBar.background'], palette.tokens['bg-panel']);
                assert.strictEqual(theme.colors['panel.border'], palette.tokens.border);
                assert.strictEqual(theme.colors['foreground'], palette.tokens.text);
                assert.strictEqual(theme.colors['descriptionForeground'], palette.tokens['text-muted']);
                assert.strictEqual(theme.colors['focusBorder'], palette.tokens.accent);
            });

            it('has 6-digit token colours and known font styles', () => {
                for (const rule of theme.tokenColors) {
                    assert.ok(rule.scope.length > 0, rule.name);
                    if (rule.settings.foreground !== undefined) {
                        assert.match(rule.settings.foreground, HEX6, rule.name);
                    }
                    for (const style of (rule.settings.fontStyle ?? '').split(' ').filter(Boolean)) {
                        assert.ok(['italic', 'bold', 'underline', 'strikethrough'].includes(style), `${rule.name}: ${style}`);
                    }
                }
            });
        });
    }

    it('returns fresh objects (Monaco mutates registered data)', () => {
        assert.notStrictEqual(buildVsCodeTheme(FORGE_DARK).colors, buildVsCodeTheme(FORGE_DARK).colors);
    });
});
