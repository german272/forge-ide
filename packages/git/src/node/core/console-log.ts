import type { GitConsoleEntry, GitConsoleSnapshotItem, GitConsoleUpdate } from '../../common/git-protocol.js';
import { maskCredentials } from '../../common/console-mask.js';
import { Emitter } from './emitter.js';

export const CONSOLE_CAPACITY = 1000;
export const CONSOLE_OUTPUT_CAP = 64 * 1024;

interface ConsoleItem {
    readonly entry: GitConsoleEntry;
    output: string;
    truncated: boolean;
    exitCode?: number;
    durationMs?: number;
}

/**
 * The Git Console: one entry per command, its (masked, capped) output and exit code, in a ring buffer.
 * Background commands keep one line without output.
 */
export class GitConsoleLog {

    readonly onEntry = new Emitter<GitConsoleEntry>();
    readonly onUpdate = new Emitter<GitConsoleUpdate>();

    protected readonly items: ConsoleItem[] = [];
    protected readonly byId = new Map<number, ConsoleItem>();
    protected nextId = 1;

    constructor(protected readonly capacity: number = CONSOLE_CAPACITY, protected readonly outputCap: number = CONSOLE_OUTPUT_CAP) { }

    start(repo: string, commandLine: string, background: boolean): number {
        const entry: GitConsoleEntry = { id: this.nextId++, repo, commandLine: maskCredentials(commandLine), startedAt: Date.now(), background };
        const item: ConsoleItem = { entry, output: '', truncated: false };
        this.items.push(item);
        this.byId.set(entry.id, item);
        while (this.items.length > this.capacity) {
            const removed = this.items.shift();
            if (removed) {
                this.byId.delete(removed.entry.id);
            }
        }
        this.onEntry.fire(entry);
        return entry.id;
    }

    append(id: number, stream: 'stdout' | 'stderr', text: string): void {
        const item = this.byId.get(id);
        if (!item || item.entry.background || item.truncated || !text) {
            return;
        }
        let chunk = maskCredentials(text);
        const room = this.outputCap - item.output.length;
        if (chunk.length > room) {
            chunk = `${chunk.substring(0, Math.max(0, room))}\n… output truncated (${Math.round(this.outputCap / 1024)} KB)\n`;
            item.truncated = true;
        }
        item.output += chunk;
        this.onUpdate.fire({ entryId: id, append: { stream, text: chunk } });
    }

    finish(id: number, exitCode: number, durationMs: number): void {
        const item = this.byId.get(id);
        if (!item) {
            return;
        }
        item.exitCode = exitCode;
        item.durationMs = durationMs;
        this.onUpdate.fire({ entryId: id, exitCode, durationMs });
    }

    /** Info line (e.g. "Authentication cancelled") appended to an entry's output. */
    info(id: number, text: string): void {
        this.append(id, 'stderr', text.endsWith('\n') ? text : `${text}\n`);
    }

    /** History of the given repositories, oldest first. */
    snapshot(repos: ReadonlySet<string>): GitConsoleSnapshotItem[] {
        const result: GitConsoleSnapshotItem[] = [];
        for (const item of this.items) {
            if (repos.has(item.entry.repo)) {
                const snapshot: { -readonly [K in keyof GitConsoleSnapshotItem]: GitConsoleSnapshotItem[K] } = { entry: item.entry, output: item.output };
                if (item.exitCode !== undefined) {
                    snapshot.exitCode = item.exitCode;
                }
                if (item.durationMs !== undefined) {
                    snapshot.durationMs = item.durationMs;
                }
                result.push(snapshot);
            }
        }
        return result;
    }

    get size(): number {
        return this.items.length;
    }

    repoOf(entryId: number): string | undefined {
        return this.byId.get(entryId)?.entry.repo;
    }

    dispose(): void {
        this.onEntry.dispose();
        this.onUpdate.dispose();
    }
}
