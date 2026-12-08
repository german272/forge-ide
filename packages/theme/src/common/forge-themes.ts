import { FORGE_DARK_ID, FORGE_LIGHT_ID } from './palettes.js';

export type ThemeKind = 'light' | 'dark' | 'hc' | 'hcLight';

/**
 * The theme `Forge: Toggle Dark/Light Theme` switches to: Forge Dark ↔ Forge Light;
 * from any other theme, to the Forge theme of the opposite brightness.
 */
export function nextForgeThemeId(currentId: string, currentKind: ThemeKind): string {
    if (currentId === FORGE_DARK_ID) {
        return FORGE_LIGHT_ID;
    }
    if (currentId === FORGE_LIGHT_ID) {
        return FORGE_DARK_ID;
    }
    return currentKind === 'light' || currentKind === 'hcLight' ? FORGE_DARK_ID : FORGE_LIGHT_ID;
}
