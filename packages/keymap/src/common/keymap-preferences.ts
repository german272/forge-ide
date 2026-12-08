import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';
import { KeymapId } from './keymap-model.js';

export const KEYMAP_PREFERENCE = 'forge.keymap';
export const DEFAULT_KEYMAP: KeymapId = 'webstorm';

export const keymapPreferenceSchema: PreferenceSchema = {
    properties: {
        [KEYMAP_PREFERENCE]: {
            type: 'string',
            enum: ['webstorm', 'vscode'],
            enumDescriptions: [
                'WebStorm shortcuts (Shift Shift, Ctrl+Shift+N, Alt+1…). On macOS they follow the JetBrains "macOS" keymap.',
                'Theia / VS Code default shortcuts, without the WebStorm overrides.'
            ],
            default: DEFAULT_KEYMAP,
            description: 'Keyboard shortcut scheme. Applied without a restart.',
            scope: PreferenceScope.User
        }
    }
};

export function toKeymapId(value: unknown): KeymapId {
    return value === 'vscode' ? 'vscode' : 'webstorm';
}

export const KeymapPreferenceContribution = Symbol('KeymapPreferenceContribution');

/** Bound in both the frontend and the backend, like Theia's own preference schemas. */
export function bindKeymapPreferences(bind: interfaces.Bind): void {
    bind(KeymapPreferenceContribution).toConstantValue({ schema: keymapPreferenceSchema });
    bind(PreferenceContribution).toService(KeymapPreferenceContribution);
}
