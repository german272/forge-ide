import { interfaces } from '@theia/core/shared/inversify';
import { PreferenceScope } from '@theia/core/lib/common/preferences';
import { PreferenceContribution, PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';
import { CHECK_AUTOMATICALLY_PREFERENCE } from '../common/update-protocol.js';

export const updatePreferenceSchema: PreferenceSchema = {
    properties: {
        [CHECK_AUTOMATICALLY_PREFERENCE]: {
            type: 'boolean',
            default: true,
            description: 'Check for Forge IDE updates automatically (30 seconds after start, then every 4 hours).',
            scope: PreferenceScope.User
        }
    }
};

export const UpdatePreferenceContribution = Symbol('UpdatePreferenceContribution');

export function bindUpdatePreferences(bind: interfaces.Bind): void {
    bind(UpdatePreferenceContribution).toConstantValue({ schema: updatePreferenceSchema });
    bind(PreferenceContribution).toService(UpdatePreferenceContribution);
}
