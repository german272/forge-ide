/** Rows, sorting and formatting of the Plugin Profiler table (pure: unit-tested). */
import type { PluginActivationState, PluginProfilerSnapshot } from '../../../common/profiler-protocol.js';

export type ProfilerRowState = PluginActivationState | 'disabled';

export interface ProfilerRow {
    readonly id: string;
    readonly version?: string;
    readonly state: ProfilerRowState;
    readonly loadMs?: number;
    readonly activateMs?: number;
    readonly cpuMs?: number;
    readonly heapDeltaMb?: number;
    /** Self time in the last CPU profile. */
    readonly profileMs?: number;
    readonly error?: string;
    readonly declarative: boolean;
    readonly disabledForProject: boolean;
}

export type ProfilerColumn = 'plugin' | 'state' | 'load' | 'activate' | 'cpu' | 'heap' | 'profile' | 'error';

export interface ProfilerColumnInfo {
    readonly column: ProfilerColumn;
    readonly label: string;
    readonly numeric: boolean;
}

export const PROFILER_COLUMNS: readonly ProfilerColumnInfo[] = [
    { column: 'plugin', label: 'Plugin', numeric: false },
    { column: 'state', label: 'State', numeric: false },
    { column: 'load', label: 'Load, ms', numeric: true },
    { column: 'activate', label: 'Activate, ms', numeric: true },
    { column: 'cpu', label: 'CPU, ms', numeric: true },
    { column: 'heap', label: 'Heap Δ, MB', numeric: true },
    { column: 'profile', label: 'Profile, ms', numeric: true },
    { column: 'error', label: 'Error', numeric: false }
];

export function stateLabel(row: ProfilerRow): string {
    if (row.state === 'disabled') {
        return 'disabled for project';
    }
    if (row.declarative) {
        return 'no code';
    }
    return row.state;
}

export function buildRows(snapshot: PluginProfilerSnapshot, disabledForProject: readonly string[]): ProfilerRow[] {
    const profile = new Map((snapshot.lastCpuProfile?.plugins ?? []).map(share => [share.id, share.selfMs]));
    const disabled = new Set(disabledForProject);
    const rows: ProfilerRow[] = snapshot.plugins.map(record => ({
        id: record.id,
        version: record.version,
        state: record.state,
        loadMs: record.loadMs,
        activateMs: record.activateMs,
        cpuMs: record.activationCpuMs,
        heapDeltaMb: record.heapDeltaMb,
        profileMs: profile.get(record.id) ?? (snapshot.lastCpuProfile && !record.declarative ? 0 : undefined),
        error: record.error,
        declarative: record.declarative === true,
        disabledForProject: disabled.has(record.id)
    }));
    const listed = new Set(rows.map(row => row.id));
    for (const id of disabled) {
        if (!listed.has(id)) {
            rows.push({ id, state: 'disabled', declarative: false, disabledForProject: true });
        }
    }
    return rows;
}

function valueOf(row: ProfilerRow, column: ProfilerColumn): number | string | undefined {
    switch (column) {
        case 'plugin': return row.id;
        case 'state': return stateLabel(row);
        case 'load': return row.loadMs;
        case 'activate': return row.activateMs;
        case 'cpu': return row.cpuMs;
        case 'heap': return row.heapDeltaMb;
        case 'profile': return row.profileMs;
        case 'error': return row.error;
    }
}

/** Sorted copy; rows without a value go last in both directions, ties by id. */
export function sortRows(rows: readonly ProfilerRow[], column: ProfilerColumn, descending: boolean): ProfilerRow[] {
    return [...rows].sort((a, b) => {
        const left = valueOf(a, column);
        const right = valueOf(b, column);
        if (left === undefined || right === undefined) {
            if (left === right) {
                return a.id.localeCompare(b.id);
            }
            return left === undefined ? 1 : -1;
        }
        const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right));
        return (descending ? -order : order) || a.id.localeCompare(b.id);
    });
}

export function formatMs(value: number | undefined): string {
    if (value === undefined) {
        return '';
    }
    if (value > 0 && value < 0.1) {
        return '<0.1';
    }
    return value >= 100 ? String(Math.round(value)) : value.toFixed(1);
}

export function formatMb(value: number | undefined): string {
    if (value === undefined) {
        return '';
    }
    const text = Math.abs(value) >= 100 ? String(Math.round(value)) : value.toFixed(1);
    return value > 0 ? `+${text}` : text;
}

export function formatDuration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) {
        return `${seconds} s`;
    }
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} min ${seconds % 60} s` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Toolbar line about the plugin host process. */
export function hostSummary(snapshot: PluginProfilerSnapshot): string {
    if (!snapshot.available) {
        return 'No plugin host profiler in this project (no plugins with code, or the plugin host is starting).';
    }
    const parts = [`Plugin host pid ${snapshot.hostPid ?? '?'}`];
    if (snapshot.memory) {
        parts.push(`memory ${Math.round(snapshot.memory.processMb)} MB`, `JS heap ${Math.round(snapshot.memory.heapUsedMb)} MB`);
    }
    if (snapshot.hostUptimeMs !== undefined) {
        parts.push(`up ${formatDuration(snapshot.hostUptimeMs)}`);
    }
    if (snapshot.hookOverheadMs !== undefined) {
        parts.push(`profiler overhead ${formatMs(snapshot.hookOverheadMs)} ms`);
    }
    return parts.join(' · ');
}

export function profileSummary(snapshot: PluginProfilerSnapshot): string | undefined {
    const profile = snapshot.lastCpuProfile;
    if (!profile) {
        return undefined;
    }
    const inPlugins = profile.plugins.reduce((sum, share) => sum + share.selfMs, 0);
    const at = new Date(profile.recordedAt).toLocaleTimeString();
    return `CPU profile at ${at}, ${formatDuration(profile.durationMs)}: busy ${formatMs(profile.busyMs)} ms — plugins ${formatMs(inPlugins)} ms, `
        + `other ${formatMs(profile.otherMs)} ms (plugin host API, Node)`;
}
