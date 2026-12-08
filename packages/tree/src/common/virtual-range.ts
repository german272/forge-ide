/** Window of rows the virtualized view keeps in the DOM. */
export interface RowRange {
    /** First rendered row (inclusive). */
    readonly start: number;
    /** Last rendered row (exclusive). */
    readonly end: number;
}

/**
 * Rows intersecting the viewport plus `overscan` rows on each side. Only these are in the DOM,
 * so a folder with 10 000 files costs the same to paint as one with 30.
 */
export function visibleRange(scrollTop: number, viewportHeight: number, rowHeight: number, total: number, overscan: number): RowRange {
    if (total <= 0 || rowHeight <= 0) {
        return { start: 0, end: 0 };
    }
    const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
    const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1;
    const start = Math.max(0, Math.min(total - 1, first) - overscan);
    const end = Math.min(total, first + visible + overscan);
    return { start, end: Math.max(start, end) };
}

/** scrollTop that brings `index` into view, or undefined when it is visible already. */
export function scrollTopToReveal(index: number, scrollTop: number, viewportHeight: number, rowHeight: number, center: boolean): number | undefined {
    const top = index * rowHeight;
    const bottom = top + rowHeight;
    if (top >= scrollTop && bottom <= scrollTop + viewportHeight) {
        return undefined;
    }
    if (center) {
        return Math.max(0, top - Math.floor((viewportHeight - rowHeight) / 2));
    }
    return top < scrollTop ? top : bottom - viewportHeight;
}
