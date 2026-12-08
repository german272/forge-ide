import * as fs from 'fs';
import { compareMetrics } from '@forge/core';

interface BenchResult {
    readonly scenarios: Record<string, { readonly median: Record<string, number> }>;
}

const [baselinePath, currentPath, thresholdArg] = process.argv.slice(2);
if (!baselinePath || !currentPath) {
    console.error('usage: yarn perf:compare <baseline.json> <current.json> [threshold=0.1]');
    process.exit(2);
}
const read = (file: string): BenchResult => JSON.parse(fs.readFileSync(file, 'utf8')) as BenchResult;
const baseline = read(baselinePath);
const current = read(currentPath);
const threshold = Number(thresholdArg ?? 0.1);

let failed = false;
for (const [scenario, data] of Object.entries(current.scenarios)) {
    const base = baseline.scenarios[scenario];
    if (!base) {
        continue;
    }
    for (const row of compareMetrics(base.median, data.median, threshold)) {
        const sign = row.change >= 0 ? '+' : '';
        console.log(`${row.regressed ? 'REGRESSION' : 'ok        '} ${scenario}.${row.metric}: ${row.baseline.toFixed(0)} → ${row.current.toFixed(0)} (${sign}${(row.change * 100).toFixed(1)}%)`);
        failed = failed || row.regressed;
    }
}
process.exit(failed ? 1 : 0);
