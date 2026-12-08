import { ContainerModule } from '@theia/core/shared/inversify';
import { bindKeymapPreferences } from '../common/keymap-preferences.js';

/** The backend validates settings.json against the same schemas as the frontend. */
export default new ContainerModule(bind => {
    bindKeymapPreferences(bind);
});
