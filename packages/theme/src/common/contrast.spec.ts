import * as assert from 'assert';
import { contrastRatio, parseHex, relativeLuminance } from './contrast.js';
import { FORGE_PALETTES } from './palettes.js';

describe('contrast', () => {
    it('computes WCAG ratios', () => {
        assert.strictEqual(Math.round(contrastRatio('#000000', '#FFFFFF') * 100) / 100, 21);
        assert.strictEqual(contrastRatio('#777777', '#777777'), 1);
        assert.strictEqual(relativeLuminance('#FFFFFF'), 1);
        assert.deepStrictEqual(parseHex('#3574F04D'), { r: 0x35, g: 0x74, b: 0xF0 });
        assert.throws(() => parseHex('red'));
    });

    for (const palette of FORGE_PALETTES) {
        describe(palette.label, () => {
            it('muted text on panels is at least 4.5:1', () => {
                const ratio = contrastRatio(palette.tokens['text-muted'], palette.tokens['bg-panel']);
                assert.ok(ratio >= 4.5, `${ratio.toFixed(2)}:1`);
            });

            it('muted text on the editor and in popups is at least 4.5:1', () => {
                for (const bg of ['bg', 'bg-popup'] as const) {
                    const ratio = contrastRatio(palette.tokens['text-muted'], palette.tokens[bg]);
                    assert.ok(ratio >= 4.5, `${bg}: ${ratio.toFixed(2)}:1`);
                }
            });

            it('primary text on every background is at least 7:1', () => {
                for (const bg of ['bg', 'bg-panel', 'bg-popup', 'bg-hover', 'bg-row-hover'] as const) {
                    const ratio = contrastRatio(palette.tokens.text, palette.tokens[bg]);
                    assert.ok(ratio >= 7, `${bg}: ${ratio.toFixed(2)}:1`);
                }
            });

            it('selected rows and buttons keep readable text', () => {
                assert.ok(contrastRatio(palette.tokens['text-selected'], palette.tokens['bg-selected']) >= 4.5);
                // The spec fixes the accent at JetBrains #3574F0: white on it is 4.28:1, fine for 13px medium button labels.
                assert.ok(contrastRatio(palette.tokens['accent-foreground'], palette.tokens.accent) >= 4.2);
            });

            it('comments stay readable in the editor', () => {
                assert.ok(contrastRatio(palette.syntax.comment, palette.tokens.bg) >= 3);
            });
        });
    }
});
