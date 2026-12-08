import * as assert from 'assert';
import { compareMetrics, median, percentile } from './perf-stats.js';

describe('perf-stats', () => {
    it('median of odd and even samples', () => {
        assert.strictEqual(median([5, 1, 3]), 3);
        assert.strictEqual(median([4, 1, 3, 2]), 2.5);
    });

    it('percentile interpolates between ranks', () => {
        assert.strictEqual(percentile([10, 20, 30, 40, 50], 0), 10);
        assert.strictEqual(percentile([10, 20, 30, 40, 50], 100), 50);
        assert.strictEqual(percentile([10, 20, 30, 40, 50], 95), 48);
    });

    it('percentile rejects empty samples and bad ranks', () => {
        assert.throws(() => percentile([], 50));
        assert.throws(() => percentile([1], 101));
    });

    it('compareMetrics flags growth above the threshold only', () => {
        const result = compareMetrics({ startMs: 1000, memMb: 400 }, { startMs: 1150, memMb: 420, newMetric: 1 });
        assert.deepStrictEqual(result.map(r => [r.metric, r.regressed]), [['startMs', true], ['memMb', false]]);
    });
});
