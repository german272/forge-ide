import { injectable } from '@theia/core/shared/inversify';
import { ColorContribution } from '@theia/core/lib/browser/color-application-contribution';
import { ColorRegistry } from '@theia/core/lib/browser/color-registry';
import { COLOR_TOKEN_NAMES, COLOR_TOKENS, colorId } from '../common/tokens.js';

/**
 * Registers every Forge colour token as a Theia colour (`forge.bg` → `--theia-forge-bg`).
 * Forge themes set them explicitly; for any other theme the defaults resolve through standard workbench colours.
 */
@injectable()
export class ForgeColorContribution implements ColorContribution {
    registerColors(colors: ColorRegistry): void {
        colors.register(...COLOR_TOKEN_NAMES.map(name => ({
            id: colorId(name),
            defaults: COLOR_TOKENS[name].defaults,
            description: `Forge: ${COLOR_TOKENS[name].description}`
        })));
    }
}
