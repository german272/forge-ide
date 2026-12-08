import type { GitGraphRow, GitGraphSegment } from '../git-advanced-protocol.js';

/**
 * Commit graph layout of the Log (pure, runs in the backend). Commits come in topological order (children
 * before parents). Between two rows the graph is a dense list of lanes, each waiting for one commit id;
 * a row is drawn in two halves:
 *   - top half: every incoming lane goes from its column at the top edge to its column in the middle; the
 *     lanes waiting for this row's commit converge into its node (branch-offs end here);
 *   - bottom half: every lane goes from its middle column to its column at the bottom edge; the node
 *     continues into its first parent (same lane, same colour) and opens a lane per other parent of a merge
 *     (or joins the lane that already waits for that parent).
 * Lanes are compacted on every row (no holes), so a closed lane makes the lanes on its right move left.
 * Colours are palette indices that stay with a lane: a branch keeps its colour along its first parents.
 * The state between rows (GraphState) is plain data, so the Log continues the layout on the next page.
 */

export interface GraphLane {
    /** The commit this lane waits for. */
    readonly oid: string;
    readonly color: number;
}

export interface GraphState {
    readonly lanes: readonly GraphLane[];
    /** Colour of the next new lane. */
    readonly nextColor: number;
}

export const EMPTY_GRAPH_STATE: GraphState = { lanes: [], nextColor: 0 };

export interface GraphCommit {
    readonly oid: string;
    readonly parents: readonly string[];
}

export interface GraphLayout {
    readonly rows: GitGraphRow[];
    /** State after the last row: pass it to the next page's layout. */
    readonly state: GraphState;
    /** Widest lane count in these rows. */
    readonly maxColumns: number;
}

interface MiddleEntry {
    readonly lane: GraphLane | undefined;
    readonly color: number;
}

/** Lays out one page of commits starting from `state` (EMPTY_GRAPH_STATE for the first page). */
export function layoutGraph(commits: readonly GraphCommit[], state: GraphState = EMPTY_GRAPH_STATE): GraphLayout {
    let lanes: readonly GraphLane[] = state.lanes;
    let nextColor = state.nextColor;
    let maxColumns = 0;
    const rows: GitGraphRow[] = [];

    for (const commit of commits) {
        const segments: GitGraphSegment[] = [];

        // Top half: incoming lanes → middle; lanes waiting for this commit converge into its node.
        const middle: MiddleEntry[] = [];
        let node = -1;
        for (let i = 0; i < lanes.length; i++) {
            const lane = lanes[i];
            if (lane.oid === commit.oid) {
                if (node < 0) {
                    node = middle.length;
                    middle.push({ lane: undefined, color: lane.color });
                }
                segments.push({ from: i, to: node, half: 'top', color: lane.color });
            } else {
                segments.push({ from: i, to: middle.length, half: 'top', color: lane.color });
                middle.push({ lane, color: lane.color });
            }
        }
        if (node < 0) {
            // Nothing waits for this commit: a branch tip, in a new lane on the right.
            node = middle.length;
            middle.push({ lane: undefined, color: nextColor++ });
        }
        const nodeColor = middle[node].color;

        // Bottom half: middle → outgoing lanes.
        const parents = unique(commit.parents);
        const outgoing: GraphLane[] = [];
        const joins: string[] = [];
        for (let p = 0; p < middle.length; p++) {
            const entry = middle[p];
            if (entry.lane) {
                segments.push({ from: p, to: outgoing.length, half: 'bottom', color: entry.color });
                outgoing.push(entry.lane);
                continue;
            }
            parents.forEach((parent, index) => {
                if (index > 0 && middle.some(other => other.lane?.oid === parent)) {
                    // A merge parent that another lane already waits for: join that lane (below).
                    joins.push(parent);
                    return;
                }
                const color = index === 0 ? nodeColor : nextColor++;
                segments.push({ from: p, to: outgoing.length, half: 'bottom', color });
                outgoing.push({ oid: parent, color });
            });
        }
        for (const parent of joins) {
            const target = outgoing.findIndex(lane => lane.oid === parent);
            if (target >= 0) {
                segments.push({ from: node, to: target, half: 'bottom', color: outgoing[target].color });
            }
        }

        maxColumns = Math.max(maxColumns, lanes.length, middle.length, outgoing.length);
        rows.push({ column: node, color: nodeColor, segments });
        lanes = outgoing;
    }
    return { rows, state: { lanes, nextColor }, maxColumns };
}

/** Rows without edges (filtered views where the parents are not listed): every node in lane 0. */
export function flatGraph(count: number): GraphLayout {
    const rows: GitGraphRow[] = [];
    for (let i = 0; i < count; i++) {
        rows.push({ column: 0, color: 0, segments: [] });
    }
    return { rows, state: EMPTY_GRAPH_STATE, maxColumns: count > 0 ? 1 : 0 };
}

function unique(values: readonly string[]): string[] {
    return values.length < 2 ? [...values] : [...new Set(values)];
}
