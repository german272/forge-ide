import * as assert from 'assert';
import { decodeShelfQuery, defaultShelfName, encodeShelfQuery, formatEntryDate, stashDiffRefs } from './shelf-query.js';

describe('stash / shelf frontend helpers', () => {

    it('round-trips shelf queries and refuses foreign ones', () => {
        const query = { projectId: 'p', shelfId: 'abc-1', path: 'dir/a b.ts', side: 'after' as const };
        assert.deepStrictEqual(decodeShelfQuery(encodeShelfQuery(query)), query);
        assert.strictEqual(decodeShelfQuery('{"repo":"/x","path":"a","ref":"HEAD"}'), undefined);
        assert.strictEqual(decodeShelfQuery('{"projectId":"p","shelfId":"s","path":"a","side":"middle"}'), undefined);
        assert.strictEqual(decodeShelfQuery('not json'), undefined);
    });

    it('formats entry dates relative to now', () => {
        const now = new Date(2026, 11, 7, 15, 30).getTime();
        assert.strictEqual(formatEntryDate(new Date(2026, 11, 7, 9, 5).getTime(), now), 'Today 09:05');
        assert.strictEqual(formatEntryDate(new Date(2026, 11, 6, 23, 59).getTime(), now), 'Yesterday 23:59');
        assert.strictEqual(formatEntryDate(new Date(2026, 2, 12, 14, 5).getTime(), now), '12 Mar 14:05');
        assert.strictEqual(formatEntryDate(new Date(2024, 2, 12, 14, 5).getTime(), now), '12 Mar 2024');
    });

    it('names shelves and builds stash diff revisions', () => {
        assert.strictEqual(defaultShelfName('  Changes '), 'Changes');
        assert.strictEqual(defaultShelfName(undefined), 'Shelved changes');
        const oid = '0123456789abcdef0123456789abcdef01234567';
        assert.deepStrictEqual(stashDiffRefs(oid, 'modified'), { left: '0123456789^1', right: '0123456789' });
        assert.deepStrictEqual(stashDiffRefs(oid, 'untracked'), { left: '0123456789^1', right: '0123456789^3' });
    });
});
