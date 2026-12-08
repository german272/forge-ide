import type { GitGraphRow } from '../../../common/git-advanced-protocol.js';

/** Theme tokens of the graph lanes (GitGraphSegment.color indexes them, modulo their count). */
const PALETTE_TOKENS = [
    '--forge-accent', '--forge-project-1', '--forge-success', '--forge-project-2', '--forge-warning', '--forge-project-3',
    '--forge-info', '--forge-project-4', '--forge-link', '--forge-project-5', '--forge-project-6'
];

/** Lanes wider than this are clipped (the graph column never takes the whole row). */
export const MAX_GRAPH_LANES = 24;

export interface GraphTheme {
    readonly colors: readonly string[];
    /** Fill of the HEAD node's ring. */
    readonly background: string;
}

export function readGraphTheme(): GraphTheme {
    const style = getComputedStyle(document.body);
    const read = (token: string, fallback: string): string => style.getPropertyValue(token).trim() || fallback;
    const fallback = read('--forge-text-muted', 'gray');
    return {
        colors: PALETTE_TOKENS.map(token => read(token, fallback)),
        background: read('--forge-bg-panel', 'transparent')
    };
}

/** Lane geometry derived from the row height (a theme token). */
export interface GraphMetrics {
    readonly rowHeight: number;
    readonly laneWidth: number;
    readonly nodeRadius: number;
    readonly lineWidth: number;
}

export function graphMetrics(rowHeight: number): GraphMetrics {
    return {
        rowHeight,
        laneWidth: Math.max(8, Math.round(rowHeight * 0.6)),
        nodeRadius: Math.max(2.5, Math.round(rowHeight * 0.17 * 2) / 2),
        lineWidth: Math.max(1.5, Math.round(rowHeight / 11 * 2) / 2)
    };
}

/** CSS width of the graph column for `lanes` lanes. */
export function graphWidth(metrics: GraphMetrics, lanes: number): number {
    return Math.max(1, Math.min(lanes, MAX_GRAPH_LANES)) * metrics.laneWidth + Math.round(metrics.laneWidth / 2);
}

/**
 * Paints one row's graph on its own small canvas (only visible rows have one): lane segments as curves
 * between the top edge, the middle and the bottom edge, then the commit node.
 */
export function paintGraphRow(canvas: HTMLCanvasElement, row: GitGraphRow, width: number, metrics: GraphMetrics, theme: GraphTheme, isHead: boolean): void {
    const ratio = window.devicePixelRatio || 1;
    const height = metrics.rowHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return;
    }
    ctx.scale(ratio, ratio);
    ctx.lineWidth = metrics.lineWidth;
    ctx.lineCap = 'round';
    const lane = metrics.laneWidth;
    const x = (column: number): number => lane / 2 + column * lane;
    const middle = height / 2;
    const color = (index: number): string => theme.colors[((index % theme.colors.length) + theme.colors.length) % theme.colors.length];
    for (const segment of row.segments) {
        const x1 = x(segment.from);
        const x2 = x(segment.to);
        const y1 = segment.half === 'top' ? 0 : middle;
        const y2 = segment.half === 'top' ? middle : height;
        ctx.strokeStyle = color(segment.color);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        if (x1 === x2) {
            ctx.lineTo(x2, y2);
        } else {
            const control = (y1 + y2) / 2;
            ctx.bezierCurveTo(x1, control, x2, control, x2, y2);
        }
        ctx.stroke();
    }
    const cx = x(row.column);
    ctx.beginPath();
    ctx.arc(cx, middle, metrics.nodeRadius + (isHead ? 1 : 0), 0, Math.PI * 2);
    if (isHead) {
        ctx.fillStyle = theme.background;
        ctx.fill();
        ctx.strokeStyle = color(row.color);
        ctx.stroke();
    } else {
        ctx.fillStyle = color(row.color);
        ctx.fill();
    }
}
