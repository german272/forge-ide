/**
 * Same as Theia's `LocalizationRegistry.flattenTranslations` (protected there): nested translation objects become
 * `parent/child` keys, non-string leaves are dropped.
 */
export function flattenTranslations(localization: unknown): Record<string, string> {
    if (!isObject(localization)) {
        return {};
    }
    const record: Record<string, string> = {};
    for (const [key, value] of Object.entries(localization)) {
        if (typeof value === 'string') {
            record[key] = value;
        } else if (isObject(value)) {
            for (const [flatKey, flatValue] of Object.entries(flattenTranslations(value))) {
                record[`${key}/${flatKey}`] = flatValue;
            }
        }
    }
    return record;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}
