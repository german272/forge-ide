import * as assert from 'assert';
import { nextForgeThemeId } from './forge-themes.js';
import { FORGE_DARK_ID, FORGE_LIGHT_ID } from './palettes.js';

describe('nextForgeThemeId', () => {
    it('switches between Forge Dark and Forge Light', () => {
        assert.strictEqual(nextForgeThemeId(FORGE_DARK_ID, 'dark'), FORGE_LIGHT_ID);
        assert.strictEqual(nextForgeThemeId(FORGE_LIGHT_ID, 'light'), FORGE_DARK_ID);
    });

    it('goes to the Forge theme of the opposite brightness from any other theme', () => {
        assert.strictEqual(nextForgeThemeId('dark', 'dark'), FORGE_LIGHT_ID);
        assert.strictEqual(nextForgeThemeId('hc-theia', 'hc'), FORGE_LIGHT_ID);
        assert.strictEqual(nextForgeThemeId('Solarized Light', 'light'), FORGE_DARK_ID);
        assert.strictEqual(nextForgeThemeId('hc-theia-light', 'hcLight'), FORGE_DARK_ID);
    });
});
