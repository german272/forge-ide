/** Median of a non-empty sample. */
export function median(values: readonly number[]): number {
    return percentile(values, 50);
}

/** Percentile (0..100) using linear interpolation between closest ranks. */
export function percentile(values: readonly number[], p: number): number {
    if (values.length === 0) {
        throw new Error('percentile() needs at least one value');
    }
    if (p < 0 || p > 100) {
        throw new Error(`percentile must be within 0..100, got ${p}`);
    }
    const sorted = [...values].sort((a, b) => a - b);
    const rank = (p / 100) * (sorted.length - 1);
    const low = Math.floor(rank);
    const high = Math.ceil(rank);
    const weight = rank - low;
    return sorted[low] + (sorted[high] - sorted[low]) * weight;
}

export interface MetricComparison {
    readonly metric: string;
    readonly baseline: number;
    readonly current: number;
    /** Relative change, e.g. 0.12 means 12% worse (all metrics are lower-is-better). */
    readonly change: number;
    readonly regressed: boolean;
}

/**
 * Compares lower-is-better metrics present in both samples.
 * A metric regresses when it grows by more than `threshold` (0.1 = 10%).
 */
export function compareMetrics(
    baseline: Readonly<Record<string, number>>,
    current: Readonly<Record<string, number>>,
    threshold = 0.1
): MetricComparison[] {
    return Object.keys(current)
        .filter(metric => typeof baseline[metric] === 'number' && baseline[metric] > 0)
        .map(metric => {
            const change = (current[metric] - baseline[metric]) / baseline[metric];
            return { metric, baseline: baseline[metric], current: current[metric], change, regressed: change > threshold };
        });
}
