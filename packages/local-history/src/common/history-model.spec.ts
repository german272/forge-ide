import * as assert from 'assert';
import {
    buildHistory, HistoryRecord, isUnderRoot, LabelRecord, nextRecordTime, parseLabels, parseRecords, PROJECT_LABEL_ID_PREFIX,
    recordAtTime, resolveRevision, serializeRecord, shouldAppend
} from './history-model.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const FILE = '/work/src/a.ts';

function record(t: number, b: string, extra: Partial<HistoryRecord> = {}): HistoryRecord {
    return { t, p: FILE, b, s: 10, k: 'save', ...extra };
}

describe('local history model', () => {

    describe('journal parsing', () => {

        it('round-trips records and sorts them by time', () => {
            const records = [record(3, B), record(1, A, { k: 'before-operation', l: 'Before Checkout' }), record(2, C, { bin: 1 })];
            const text = records.map(serializeRecord).join('');
            assert.ok(text.endsWith('\n'));
            assert.deepStrictEqual(parseRecords(text).map(r => r.t), [1, 2, 3]);
            assert.deepStrictEqual(parseRecords(text)[0], records[1]);
            assert.strictEqual(parseRecords(text)[1].bin, 1);
        });

        it('skips a torn last line, garbage and invalid records', () => {
            const good = serializeRecord(record(1, A));
            const text = [
                good.trim(),
                '{"t":2,"p":"/work/src/a.ts","b":"' + B + '","s":1,"k":"save"', // torn append
                'not json',
                JSON.stringify({ t: 3, p: FILE, b: 'xyz', s: 1, k: 'save' }), // bad blob name
                JSON.stringify({ t: 4, p: FILE, b: A, s: 1, k: 'other' }), // unknown kind
                JSON.stringify({ t: 5, p: FILE, b: A, s: -1, k: 'save' }), // negative size
                JSON.stringify({ t: 6, p: FILE, b: A, s: 1, k: 'save', l: 7 }), // label not a string
                JSON.stringify(null),
                ''
            ].join('\n');
            assert.deepStrictEqual(parseRecords(text).map(r => r.t), [1]);
        });

        it('keeps only the records of the requested path (hash collisions)', () => {
            const text = serializeRecord(record(1, A)) + serializeRecord({ ...record(2, B), p: '/other.ts' });
            assert.deepStrictEqual(parseRecords(text, FILE).map(r => r.t), [1]);
            assert.strictEqual(parseRecords(text).length, 2);
        });

        it('parses labels', () => {
            const labels: LabelRecord[] = [{ t: 5, l: 'Release', r: '/work' }, { t: 2, l: 'Start', r: '/work' }];
            const text = labels.map(serializeRecord).join('') + '{"t":9}\n';
            assert.deepStrictEqual(parseLabels(text), [labels[1], labels[0]]);
        });
    });

    it('gives new records strictly increasing times', () => {
        assert.strictEqual(nextRecordTime(100, undefined), 100);
        assert.strictEqual(nextRecordTime(100, 50), 100);
        assert.strictEqual(nextRecordTime(100, 100), 101);
        assert.strictEqual(nextRecordTime(90, 100), 101, 'the clock went back');
    });

    it('stores identical consecutive content once, but keeps new labels', () => {
        assert.strictEqual(shouldAppend(undefined, A, 'save', undefined), true);
        assert.strictEqual(shouldAppend(record(1, A), B, 'save', undefined), true);
        assert.strictEqual(shouldAppend(record(1, A), A, 'save', undefined), false);
        assert.strictEqual(shouldAppend(record(1, A), A, 'before-operation', 'Before Checkout'), true);
        assert.strictEqual(shouldAppend(record(1, A, { l: 'Before Checkout' }), A, 'before-operation', 'Before Checkout'), false);
        assert.strictEqual(shouldAppend(record(1, A, { l: 'Before Checkout' }), A, 'save', undefined), false);
        assert.strictEqual(shouldAppend(record(1, A), A, 'label', 'Release'), true);
    });

    it('tells whether a path is inside a project root', () => {
        assert.strictEqual(isUnderRoot('/work/a.ts', '/work'), true);
        assert.strictEqual(isUnderRoot('/work/a.ts', '/work/'), true);
        assert.strictEqual(isUnderRoot('/work', '/work'), true);
        assert.strictEqual(isUnderRoot('/workspace/a.ts', '/work'), false);
        assert.strictEqual(isUnderRoot('/a.ts', '/'), true);
    });

    it('finds the record at a time', () => {
        const records = [record(10, A), record(20, B), record(30, C)];
        assert.strictEqual(recordAtTime(records, 5), undefined);
        assert.strictEqual(recordAtTime(records, 10)?.b, A);
        assert.strictEqual(recordAtTime(records, 25)?.b, B);
        assert.strictEqual(recordAtTime(records, 99)?.b, C);
    });

    describe('history', () => {

        const records = [
            record(10, A),
            record(20, B, { k: 'before-operation', l: 'Before Checkout' }),
            record(30, C, { s: 99, bin: 1 }),
            record(40, C, { k: 'label', l: 'Mine' })
        ];
        const labels: LabelRecord[] = [
            { t: 5, l: 'Too early', r: '/work' },
            { t: 25, l: 'Release', r: '/work' },
            { t: 26, l: 'Other project', r: '/elsewhere' },
            { t: 39, l: 'Mine', r: '/work' }, // the file has its own record of this label
            { t: 30, l: 'Same time', r: '/work/src' }
        ];

        it('lists revisions newest first with project labels', () => {
            const history = buildHistory(FILE, records, labels);
            assert.deepStrictEqual(history.map(r => r.id), ['40', '30', `${PROJECT_LABEL_ID_PREFIX}30`, `${PROJECT_LABEL_ID_PREFIX}25`, '20', '10', `${PROJECT_LABEL_ID_PREFIX}5`]);
            assert.deepStrictEqual(history[0], { id: '40', time: 40, kind: 'label', label: 'Mine', size: 10, binary: undefined, hasContent: true });
            assert.strictEqual(history[1].binary, true);
            assert.deepStrictEqual(history[3], { id: 'L25', time: 25, kind: 'label', label: 'Release', size: 10, binary: undefined, hasContent: true });
            assert.strictEqual(history[4].label, 'Before Checkout');
            assert.strictEqual(history[4].kind, 'before-operation');
            assert.strictEqual(history[6].hasContent, false, 'no content before the first revision');
            assert.strictEqual(history[6].size, undefined);
        });

        it('resolves revision ids to the record holding the content', () => {
            assert.strictEqual(resolveRevision(FILE, records, labels, '20')?.b, B);
            assert.strictEqual(resolveRevision(FILE, records, labels, 'L25')?.t, 20);
            assert.strictEqual(resolveRevision(FILE, records, labels, 'L5'), undefined);
            assert.strictEqual(resolveRevision(FILE, records, labels, 'L26'), undefined, 'label of another project');
            assert.strictEqual(resolveRevision(FILE, records, labels, '21'), undefined);
            assert.strictEqual(resolveRevision(FILE, records, labels, 'nope'), undefined);
        });

        it('is empty for an unknown file', () => {
            assert.deepStrictEqual(buildHistory('/other/x.ts', [], labels), []);
        });
    });
});
