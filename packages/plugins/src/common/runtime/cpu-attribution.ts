/**
 * Attribution of a V8 sampling CPU profile (`Profiler.stop` of node:inspector) to plugins by the folder of the
 * script each sample's top frame belongs to. Pure: no Node imports (the hook bundles it, unit tests run it).
 */
import type { PluginCpuProfile, PluginCpuShare } from '../profiler-protocol.js';

export interface CpuProfileCallFrame {
    readonly functionName: string;
    readonly url: string;
}

export interface CpuProfileNode {
    readonly id: number;
    readonly callFrame: CpuProfileCallFrame;
}

/** The subset of DevTools' `Profiler.Profile` we read. Times are microseconds. */
export interface CpuProfileData {
    readonly nodes: readonly CpuProfileNode[];
    readonly startTime: number;
    readonly endTime: number;
    readonly samples?: readonly number[];
    readonly timeDeltas?: readonly number[];
}

export interface PluginFolder {
    readonly id: string;
    /** Absolute folder of the plugin (where its package.json is), without a trailing slash. */
    readonly folder: string;
}

/** Pseudo frames that are not JS work: excluded from busy time. */
const NOT_BUSY = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);

/** `file:///a/b%20c.js` → `/a/b c.js`; plain paths stay; other schemes (node:, evalmachine) → ''. */
export function scriptPath(url: string): string {
    if (!url) {
        return '';
    }
    if (url.startsWith('file://')) {
        try {
            return decodeURIComponent(url.slice('file://'.length).replace(/^localhost/, ''));
        } catch {
            return url.slice('file://'.length);
        }
    }
    return url.startsWith('/') ? url : '';
}

/** Finds the plugin a script belongs to (the deepest folder wins: a plugin may live inside another's folder). */
export class PluginFolderIndex {
    protected readonly folders: readonly PluginFolder[];
    protected readonly cache = new Map<string, string | undefined>();

    constructor(folders: readonly PluginFolder[]) {
        this.folders = folders
            .map(entry => ({ id: entry.id, folder: entry.folder.replace(/\/+$/, '') }))
            .filter(entry => entry.folder.length > 0)
            .sort((a, b) => b.folder.length - a.folder.length);
    }

    pluginOf(path: string): string | undefined {
        if (!path) {
            return undefined;
        }
        if (this.cache.has(path)) {
            return this.cache.get(path);
        }
        const match = this.folders.find(entry => path === entry.folder || path.startsWith(`${entry.folder}/`));
        this.cache.set(path, match?.id);
        return match?.id;
    }
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Self time (µs) per profile node from the sample stream; the last sample lasts until endTime. */
export function selfTimeByNode(profile: CpuProfileData): Map<number, number> {
    const result = new Map<number, number>();
    const samples = profile.samples ?? [];
    const deltas = profile.timeDeltas ?? [];
    let time = profile.startTime;
    const stamps: number[] = [];
    for (let i = 0; i < samples.length; i++) {
        time += deltas[i] ?? 0;
        stamps.push(time);
    }
    for (let i = 0; i < samples.length; i++) {
        const next = i + 1 < samples.length ? stamps[i + 1] : profile.endTime;
        const duration = Math.max(0, next - stamps[i]);
        result.set(samples[i], (result.get(samples[i]) ?? 0) + duration);
    }
    return result;
}

export function attributeCpuProfile(profile: CpuProfileData, plugins: readonly PluginFolder[], recordedAt: number): PluginCpuProfile {
    const index = new PluginFolderIndex(plugins);
    const nodes = new Map<number, CpuProfileNode>();
    for (const node of profile.nodes) {
        nodes.set(node.id, node);
    }
    let busyUs = 0;
    const perPlugin = new Map<string, number>();
    for (const [nodeId, selfUs] of selfTimeByNode(profile)) {
        const frame = nodes.get(nodeId)?.callFrame;
        if (!frame || NOT_BUSY.has(frame.functionName)) {
            continue;
        }
        busyUs += selfUs;
        const plugin = index.pluginOf(scriptPath(frame.url));
        if (plugin) {
            perPlugin.set(plugin, (perPlugin.get(plugin) ?? 0) + selfUs);
        }
    }
    const shares: PluginCpuShare[] = [...perPlugin]
        .map(([id, us]) => ({ id, selfMs: round1(us / 1000) }))
        .filter(share => share.selfMs > 0)
        .sort((a, b) => b.selfMs - a.selfMs || a.id.localeCompare(b.id));
    const pluginUs = [...perPlugin.values()].reduce((sum, us) => sum + us, 0);
    return {
        recordedAt,
        durationMs: round1(Math.max(0, profile.endTime - profile.startTime) / 1000),
        busyMs: round1(busyUs / 1000),
        plugins: shares,
        otherMs: round1(Math.max(0, busyUs - pluginUs) / 1000)
    };
}
