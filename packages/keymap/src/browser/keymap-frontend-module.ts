import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution, KeybindingRegistry } from '@theia/core/lib/browser';
import { CommandContribution } from '@theia/core/lib/common';
import { bindKeymapPreferences } from '../common/keymap-preferences.js';
import { ForgeKeybindingRegistry } from './forge-keybinding-registry.js';
import { WebStormKeymapContribution } from './webstorm-keymap-contribution.js';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bindKeymapPreferences(bind);

    bind(ForgeKeybindingRegistry).toSelf().inSingletonScope();
    rebind(KeybindingRegistry).toService(ForgeKeybindingRegistry);

    bind(WebStormKeymapContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(WebStormKeymapContribution);
    bind(CommandContribution).toService(WebStormKeymapContribution);
});
