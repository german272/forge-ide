import { FSWatcher, promises as fs, watch } from 'fs';
import * as path from 'path';
import { SCRIPT_CONTENT_FILES, SCRIPT_FILES, ScriptPlatform, discoverScripts } from '../common/script-discovery.js';
import type { ProjectScript } from '../common/terminal-protocol.js';

/** Changes to script files are reported after this quiet period (editors save in several steps). */
export const SCRIPTS_CHANGE_DEBOUNCE = 300;
/** Roots watched at most; the least recently listed one stops being watched. */
const MAX_WATCHED_ROOTS = 32;
/** Script files larger than this are ignored (a generated Makefile, a huge package.json). */
const MAX_FILE_SIZE = 2 * 1024 * 1024;

const ROOT_NAMES: ReadonlySet<string> = new Set([...SCRIPT_FILES.filter(name => !name.includes('/')), '.vscode']);

interface RootWatch {
    readonly watchers: FSWatcher[];
    timer?: ReturnType<typeof setTimeout>;
    /** .vscode was created or removed: its watcher is set up anew. */
    rewatch?: boolean;
}

/**
 * Reads the script sources of a project root (root only, no deep scan), caches the result and watches
 * the files: a change drops the cache and calls `onChanged(root)` (debounced).
 */
export class ScriptService {

    protected readonly cache = new Map<string, Promise<ProjectScript[]>>();
    protected readonly watches = new Map<string, RootWatch>();
    protected disposed = false;

    constructor(protected readonly onChanged: (root: string) => void, protected readonly platform: ScriptPlatform = process.platform as ScriptPlatform) { }

    list(root: string): Promise<ProjectScript[]> {
        let result = this.cache.get(root);
        if (!result) {
            result = this.read(root);
            this.cache.set(root, result);
            result.catch(() => this.cache.delete(root));
        }
        this.watch(root);
        return result;
    }

    dispose(): void {
        this.disposed = true;
        for (const root of [...this.watches.keys()]) {
            this.unwatch(root);
        }
        this.cache.clear();
    }

    protected async read(root: string): Promise<ProjectScript[]> {
        let names: string[];
        try {
            names = await fs.readdir(root);
        } catch {
            return [];
        }
        const rootFiles = new Set(names);
        const wanted = [...SCRIPT_CONTENT_FILES].filter(file => rootFiles.has(file.split('/')[0]));
        const contents = new Map<string, string>();
        await Promise.all(wanted.map(async file => {
            const absolute = path.join(root, ...file.split('/'));
            try {
                const stat = await fs.stat(absolute);
                if (stat.isFile() && stat.size <= MAX_FILE_SIZE) {
                    contents.set(file, await fs.readFile(absolute, 'utf8'));
                }
            } catch {
                // Vanished or unreadable: skip.
            }
        }));
        return discoverScripts({ root, rootFiles, contents, platform: this.platform });
    }

    protected watch(root: string): void {
        if (this.disposed) {
            return;
        }
        const existing = this.watches.get(root);
        if (existing) {
            // Most recently used last.
            this.watches.delete(root);
            this.watches.set(root, existing);
            return;
        }
        while (this.watches.size >= MAX_WATCHED_ROOTS) {
            const oldest = this.watches.keys().next().value;
            if (oldest === undefined) {
                break;
            }
            this.unwatch(oldest);
            this.cache.delete(oldest);
        }
        const entry: RootWatch = { watchers: [] };
        this.watches.set(root, entry);
        this.addWatcher(root, entry, root, name => name === null || ROOT_NAMES.has(name));
        this.addWatcher(root, entry, path.join(root, '.vscode'), name => name === null || name === 'tasks.json');
    }

    protected addWatcher(root: string, entry: RootWatch, dir: string, relevant: (name: string | null) => boolean): void {
        try {
            const watcher = watch(dir, { persistent: false }, (_event, name) => {
                const fileName = typeof name === 'string' ? name : null;
                if (relevant(fileName)) {
                    this.changed(root, entry, fileName === '.vscode');
                }
            });
            watcher.on('error', () => watcher.close());
            entry.watchers.push(watcher);
        } catch {
            // Missing directory (no .vscode) or no watcher available: the cache is refreshed on changes only.
        }
    }

    protected changed(root: string, entry: RootWatch, vscodeDirChanged: boolean): void {
        if (this.watches.get(root) !== entry) {
            return;
        }
        if (entry.timer) {
            clearTimeout(entry.timer);
        }
        entry.rewatch = entry.rewatch || vscodeDirChanged;
        entry.timer = setTimeout(() => {
            entry.timer = undefined;
            if (this.watches.get(root) !== entry) {
                return;
            }
            this.cache.delete(root);
            if (entry.rewatch) {
                // .vscode created or removed: watch it anew.
                this.unwatch(root);
                this.watch(root);
            }
            this.onChanged(root);
        }, SCRIPTS_CHANGE_DEBOUNCE);
    }

    protected unwatch(root: string): void {
        const entry = this.watches.get(root);
        if (!entry) {
            return;
        }
        this.watches.delete(root);
        if (entry.timer) {
            clearTimeout(entry.timer);
        }
        for (const watcher of entry.watchers) {
            watcher.close();
        }
    }
}
