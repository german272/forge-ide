import * as assert from 'assert';
import { parseFootprintSummaryMb } from './footprint.js';

describe('parseFootprintSummaryMb', () => {
    it('reads the summary line in MB and GB', () => {
        assert.strictEqual(parseFootprintSummaryMb('zsh [1]: 64-bit Footprint: 4080 KB\nSummary Footprint: 629 MB\n'), 629);
        assert.strictEqual(parseFootprintSummaryMb('Summary Footprint: 1.5 GB'), 1536);
    });

    it('returns undefined when there is no summary', () => {
        assert.strictEqual(parseFootprintSummaryMb('Footprint: 12 MB'), undefined);
    });
});
