import { PreferenceSchema } from '@theia/core/lib/common/preferences/preference-schema';
import { PreferenceScope } from '@theia/core/lib/common/preferences/preference-scope';

export const REDUCE_MOTION_PREFERENCE = 'forge.reduceMotion';

export const forgeThemePreferenceSchema: PreferenceSchema = {
    scope: PreferenceScope.User,
    properties: {
        [REDUCE_MOTION_PREFERENCE]: {
            type: 'boolean',
            default: false,
            description: 'Turn off interface animations. The system "reduce motion" setting is always respected.'
        }
    }
};
