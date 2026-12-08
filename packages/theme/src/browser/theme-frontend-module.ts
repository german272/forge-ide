import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser/frontend-application-contribution';
import { ColorContribution } from '@theia/core/lib/browser/color-application-contribution';
import { CommandContribution } from '@theia/core/lib/common/command';
import { PreferenceContribution } from '@theia/core/lib/common/preferences/preference-schema';
import { ForgeColorContribution } from './forge-color-contribution.js';
import { ForgeThemeContribution } from './forge-theme-contribution.js';
import { forgeThemePreferenceSchema } from './forge-theme-preferences.js';
import '../../src/browser/style/fonts.css';
import '../../src/browser/style/tokens.css';
import '../../src/browser/style/icons.css';
import '../../src/browser/style/polish.css';

export default new ContainerModule(bind => {
    bind(ForgeColorContribution).toSelf().inSingletonScope();
    bind(ColorContribution).toService(ForgeColorContribution);
    bind(ForgeThemeContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ForgeThemeContribution);
    bind(CommandContribution).toService(ForgeThemeContribution);
    bind(PreferenceContribution).toConstantValue({ schema: forgeThemePreferenceSchema });
});
