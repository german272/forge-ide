import * as assert from 'node:assert';
import { flattenTranslations } from './translations.js';

describe('flattenTranslations', () => {
    it('flattens nested objects to slash-separated keys and drops non-strings', () => {
        assert.deepStrictEqual(flattenTranslations({ a: 'A', b: { c: 'C', d: { e: 'E' } }, n: 1, z: null }),
            { a: 'A', 'b/c': 'C', 'b/d/e': 'E' });
    });
    it('returns an empty record for non-objects', () => {
        assert.deepStrictEqual(flattenTranslations('x'), {});
        assert.deepStrictEqual(flattenTranslations(undefined), {});
    });
});
