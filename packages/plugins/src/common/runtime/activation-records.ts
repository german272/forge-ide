/**
 * Bookkeeping of plugin load / activation in the plugin host (Plugin Profiler). Pure: the hook passes
 * resource samples in, so the logic is unit-tested without a plugin host.
 */
import type { PluginActivationRecord, PluginActivationState } from '../profiler-protocol.js';

/** A plugin's main module, as the hook recognised it. */
export interface PluginMainInfo {
    /** Unversioned id `publisher.name`, lower-case (Theia's `PluginIdentifiers.componentsToUnversionedId`). */
    readonly id: string;
    readonly version?: string;
    /** Folder of the plugin's package.json. */
    readonly folder: string;
    /** `activate` (VS Code) or `start` (Theia plugins). */
    readonly startMethod: string;
}

export interface ResourceSample {
    /** ms since the plugin host process started. */
    readonly time: number;
    /** user + system CPU of the process, ms. */
    readonly cpuMs: number;
    readonly heapBytes: number;
}

interface MutableRecord {
    readonly info: PluginMainInfo;
    state: PluginActivationState;
    readonly start: ResourceSample;
    loadEnd?: ResourceSample;
    activateStart?: ResourceSample;
    /** CPU at the end of the synchronous part of activate() (or of the load when there is no activate). */
    syncEndCpuMs?: number;
    end?: ResourceSample;
    error?: string;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const MB = 1024 * 1024;

export function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message || error.name;
    }
    try {
        return typeof error === 'string' ? error : JSON.stringify(error) ?? String(error);
    } catch {
        return String(error);
    }
}

/** Unversioned plugin id as Theia builds it: `<publisher|<unpublished>>.<name>`, lower-case. */
export function unversionedPluginId(publisher: string | undefined, name: string): string {
    return `${(publisher ?? '<unpublished>').toLowerCase()}.${name.toLowerCase()}`;
}

export class ActivationRecords {

    protected readonly records = new Map<string, MutableRecord>();

    /** The main module starts loading (a plugin host restart in the same process starts a fresh record). */
    beginLoad(info: PluginMainInfo, sample: ResourceSample): void {
        this.records.set(info.id, { info, state: 'activating', start: sample });
    }

    loadSucceeded(id: string, sample: ResourceSample, hasStartMethod: boolean): void {
        const record = this.records.get(id);
        if (!record) {
            return;
        }
        record.loadEnd = sample;
        if (hasStartMethod) {
            record.state = 'loaded';
        } else {
            // Theia treats such a module as the plugin's exports: it is active once loaded.
            record.state = 'activated';
            record.syncEndCpuMs = sample.cpuMs;
            record.end = sample;
        }
    }

    loadFailed(id: string, sample: ResourceSample, error: unknown): void {
        const record = this.records.get(id);
        if (!record) {
            return;
        }
        record.loadEnd = sample;
        record.syncEndCpuMs = sample.cpuMs;
        record.end = sample;
        record.state = 'failed';
        record.error = errorMessage(error);
    }

    activateStarted(id: string, sample: ResourceSample): void {
        const record = this.records.get(id);
        if (!record || record.activateStart) {
            return;
        }
        record.activateStart = sample;
        record.state = 'activating';
    }

    /** activate() returned (its promise may still be pending). */
    activateReturned(id: string, cpuMs: number): void {
        const record = this.records.get(id);
        if (record && record.syncEndCpuMs === undefined) {
            record.syncEndCpuMs = cpuMs;
        }
    }

    activateSettled(id: string, sample: ResourceSample, error?: unknown, failed = false): void {
        const record = this.records.get(id);
        if (!record || record.end) {
            return;
        }
        if (record.syncEndCpuMs === undefined) {
            record.syncEndCpuMs = sample.cpuMs;
        }
        record.end = sample;
        record.state = failed ? 'failed' : 'activated';
        if (failed) {
            record.error = errorMessage(error);
        }
    }

    has(id: string): boolean {
        return this.records.has(id);
    }

    /** Plugin folders for CPU attribution. */
    folders(): { id: string; folder: string }[] {
        return [...this.records.values()].map(record => ({ id: record.info.id, folder: record.info.folder }));
    }

    isInsidePluginFolder(file: string): boolean {
        for (const record of this.records.values()) {
            if (file.startsWith(`${record.info.folder}/`)) {
                return true;
            }
        }
        return false;
    }

    snapshot(): PluginActivationRecord[] {
        return [...this.records.values()]
            .sort((a, b) => a.start.time - b.start.time)
            .map(record => toRecord(record));
    }
}

function toRecord(record: MutableRecord): PluginActivationRecord {
    const { info, start, loadEnd, activateStart, end } = record;
    const result: { -readonly [K in keyof PluginActivationRecord]: PluginActivationRecord[K] } = {
        id: info.id,
        state: record.state,
        startedAt: round1(start.time)
    };
    if (info.version) {
        result.version = info.version;
    }
    if (loadEnd) {
        result.loadMs = round1(loadEnd.time - start.time);
    }
    if (activateStart && end) {
        result.activateMs = round1(end.time - activateStart.time);
    }
    if (record.syncEndCpuMs !== undefined && end) {
        result.activationCpuMs = round1(record.syncEndCpuMs - start.cpuMs);
    }
    if (end) {
        result.heapDeltaMb = round1((end.heapBytes - start.heapBytes) / MB);
    }
    if (record.error !== undefined) {
        result.error = record.error;
    }
    return result;
}
