import { injectable } from '@theia/core/shared/inversify';
import { LocalizationContribution, LocalizationRegistry } from '@theia/core/lib/node/i18n/localization-contribution';
import { flattenTranslations } from '../common/translations.js';

type TranslationModule = Promise<{ default: unknown }>;

/**
 * Replaces Theia's `TheiaLocalizationContribution`, which imports and flattens the translations of all 14 languages it
 * ships (3.5 MB of JSON inlined in the backend bundle) while the backend starts: ~30 ms before the backend listens and
 * the flattened maps stay in the heap. Here each language is registered with a loader, so only a language that is
 * actually selected is read. The list matches Theia 1.77's.
 */
const LANGUAGES: ReadonlyArray<[string, () => TranslationModule]> = [
    ['zh-cn', () => import('@theia/core/i18n/nls.zh-cn.json', { with: { type: 'json' } })],
    ['zh-tw', () => import('@theia/core/i18n/nls.zh-tw.json', { with: { type: 'json' } })],
    ['fr', () => import('@theia/core/i18n/nls.fr.json', { with: { type: 'json' } })],
    ['de', () => import('@theia/core/i18n/nls.de.json', { with: { type: 'json' } })],
    ['it', () => import('@theia/core/i18n/nls.it.json', { with: { type: 'json' } })],
    ['es', () => import('@theia/core/i18n/nls.es.json', { with: { type: 'json' } })],
    ['ja', () => import('@theia/core/i18n/nls.ja.json', { with: { type: 'json' } })],
    ['ko', () => import('@theia/core/i18n/nls.ko.json', { with: { type: 'json' } })],
    ['ru', () => import('@theia/core/i18n/nls.ru.json', { with: { type: 'json' } })],
    ['pt-br', () => import('@theia/core/i18n/nls.pt-br.json', { with: { type: 'json' } })],
    ['tr', () => import('@theia/core/i18n/nls.tr.json', { with: { type: 'json' } })],
    ['pl', () => import('@theia/core/i18n/nls.pl.json', { with: { type: 'json' } })],
    ['cs', () => import('@theia/core/i18n/nls.cs.json', { with: { type: 'json' } })],
    ['hu', () => import('@theia/core/i18n/nls.hu.json', { with: { type: 'json' } })]
];

@injectable()
export class LazyTheiaLocalizationContribution implements LocalizationContribution {

    async registerLocalizations(registry: LocalizationRegistry): Promise<void> {
        for (const [languageId, load] of LANGUAGES) {
            let translations: Promise<Record<string, string>> | undefined;
            registry.registerLocalization({
                languageId,
                getTranslations: () => translations ??= load().then(module => flattenTranslations(module.default))
            });
        }
    }
}
