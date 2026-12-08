import * as assert from 'assert';
import { commitLabel, isSubmoduleConflict, mergeSourceName, parseUnmerged, sideState } from './conflicts-parser.js';

describe('conflicts parser', () => {

    it('groups ls-files -u stages by path', () => {
        const output = [
            '100644 aaa 1\tsrc/both.ts', '100644 bbb 2\tsrc/both.ts', '100644 ccc 3\tsrc/both.ts',
            '100644 ddd 1\tdeleted-by-them.ts', '100644 eee 2\tdeleted-by-them.ts',
            '100644 fff 2\tadded by both.ts', '100644 ggg 3\tadded by both.ts',
            '100644 hhh 1\tdeleted-by-us.ts', '100644 iii 3\tdeleted-by-us.ts',
            ''
        ].join('\0');
        const entries = parseUnmerged(output);
        assert.deepStrictEqual(entries.map(e => e.path), ['src/both.ts', 'deleted-by-them.ts', 'added by both.ts', 'deleted-by-us.ts']);
        assert.deepStrictEqual(entries.map(e => [sideState(e, 'ours'), sideState(e, 'theirs')]), [
            ['modified', 'modified'], ['modified', 'deleted'], ['added', 'added'], ['deleted', 'modified']
        ]);
        assert.strictEqual(entries[0].stages[2]?.oid, 'bbb');
        assert.ok(!isSubmoduleConflict(entries[0]));
        assert.ok(isSubmoduleConflict(parseUnmerged(['160000 abc 2\tsub', '160000 abd 3\tsub', ''].join('\0'))[0]));
        assert.deepStrictEqual(parseUnmerged(''), []);
    });

    it('extracts the merged branch from MERGE_MSG', () => {
        assert.strictEqual(mergeSourceName("Merge branch 'feature'\n\n# Conflicts:\n#\ta.ts\n"), 'feature');
        assert.strictEqual(mergeSourceName("Merge branch 'feature/x' into main"), 'feature/x');
        assert.strictEqual(mergeSourceName("Merge remote-tracking branch 'origin/dev'"), 'origin/dev');
        assert.strictEqual(mergeSourceName("Merge tag 'v1.0'"), 'v1.0');
        assert.strictEqual(mergeSourceName("Merge commit 'abc1234'"), 'abc1234');
        assert.strictEqual(mergeSourceName('Something else'), undefined);
    });

    it('formats commit labels', () => {
        assert.strictEqual(commitLabel('abc1234', 'Fix it'), 'abc1234 Fix it');
        assert.strictEqual(commitLabel('abc1234', ''), 'abc1234');
        assert.strictEqual(commitLabel('abc1234', 'x'.repeat(80)).length, 'abc1234 '.length + 60);
    });
});
