import { ForgeInteractionMark, ForgeMeasureName } from '@forge/core';
import type { ToggleMarkInfo } from '../../common/panel-state.js';

/** Runs `callback` once the current frame has been painted. */
export function afterPaint(callback: () => void): void {
    requestAnimationFrame(() => setTimeout(callback, 0));
}

export function recordMeasure(name: ForgeMeasureName, start: number, end: number = performance.now()): void {
    try {
        performance.measure(name, { start, end: Math.max(start, end) });
    } catch (error) {
        console.warn(`Forge: could not record ${name}`, error);
    }
}

function toolWindowIdOfDetail(detail: unknown): string | undefined {
    if (typeof detail === 'object' && detail !== null && 'id' in detail) {
        const id = (detail as { readonly id: unknown }).id;
        return typeof id === 'string' ? id : undefined;
    }
    return undefined;
}

/** The latest `forge:tool-window-toggle` mark (recorded by layout at the start of every toggle). */
export function latestToggleMark(): ToggleMarkInfo | undefined {
    const entries = performance.getEntriesByName(ForgeInteractionMark.ToolWindowToggle, 'mark');
    const last = entries[entries.length - 1];
    if (!last) {
        return undefined;
    }
    const detail = last instanceof PerformanceMark ? last.detail : undefined;
    return { startTime: last.startTime, toolWindowId: toolWindowIdOfDetail(detail) };
}
