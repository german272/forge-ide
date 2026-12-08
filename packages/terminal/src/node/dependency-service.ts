import { FSWatcher, promises as fs, watch } from 'fs';
import * as path from 'path';
import { checkDependencies, DEPENDENCY_ROOT_FILES, declaredDependencies, DependencyStatus, packagePath } from '../common/dependency-check.js';

/** An install touches node_modules thousands of times: report once it has been quiet this long. */
export const DEPENDENCIES_CHANGE_DEBOUNCE = 1000;
/** Roots watched at most; the least recently checked one stops being watched. */
const MAX_WATCHED_ROOTS = 32;
const MAX_PACKAGE_JSON_SIZE = 2 * 1024 * 1024;

interface RootWatch {
    root?: FSWatcher;
    nodeModules?: FSWatcher;
    timer?: ReturnType<typeof setTimeout>;
}

/**
 * Checks whether the root package.json's dependencies are installed (spec «Скрипты проекта в один клик»).
 * Reads the root folder, package.json and the top level of node_modules (and its `@scope` folders for
 * scoped packages) — never deeper. Watches the root and node_modules without recursion: a change calls
 * `onChanged(root)` after DEPENDENCIES_CHANGE_DEBOUNCE.
 */
export class DependencyService {

    protected readonly watches = new Map<string, RootWatch>();
    protected disposed = false;

    constructor(protected readonly onChanged: (root: string) => void, protected readonly debounceMs = DEPENDENCIES_CHANGE_DEBOUNCE) { }

    async check(root: string): Promise<DependencyStatus> {
        this.watch(root);
        let names: string[];
        try {
            names = await fs.readdir(root);
        } catch {
            names = [];
        }
        const rootFiles = new Set(names);
        const packageJson = rootFiles.has('package.json') ? await this.readPackageJson(path.join(root, 'package.json')) : undefined;
        const installed = new Set<string>();
        if (packageJson !== undefined && rootFiles.has('node_modules')) {
            await this.listInstalled(path.join(root, 'node_modules'), declaredDependencies(packageJson) ?? [], installed);
        }
        return checkDependencies({ root, rootFiles, packageJson, isInstalled: name => installed.has(name) });
    }

    dispose(): void {
        this.disposed = true;
        for (const root of [...this.watches.keys()]) {
            this.unwatch(root);
        }
    }

    protected async readPackageJson(file: string): Promise<string | undefined> {
        try {
            const stat = await fs.stat(file);
            return stat.isFile() && stat.size <= MAX_PACKAGE_JSON_SIZE ? await fs.readFile(file, 'utf8') : undefined;
        } catch {
            return undefined;
        }
    }

    /** Fills `installed` with the declared names found at the top of node_modules (one readdir per scope). */
    protected async listInstalled(nodeModules: string, declared: readonly string[], installed: Set<string>): Promise<void> {
        let top: string[];
        try {
            top = await fs.readdir(nodeModules);
        } catch {
            return;
        }
        const topNames = new Set(top);
        const scopes = new Set(declared.map(packagePath).filter(parts => parts.length === 2 && topNames.has(parts[0])).map(parts => parts[0]));
        const scoped = new Map<string, Set<string>>();
        await Promise.all([...scopes].map(async scope => {
            try {
                scoped.set(scope, new Set(await fs.readdir(path.join(nodeModules, scope))));
            } catch {
                // Not a folder: none of its packages are installed.
            }
        }));
        for (const name of declared) {
            const parts = packagePath(name);
            if (parts.length === 1 ? topNames.has(name) : scoped.get(parts[0])?.has(parts[1])) {
                installed.add(name);
            }
        }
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
        }
        const entry: RootWatch = {};
        this.watches.set(root, entry);
        entry.root = this.createWatcher(root, name => {
            if (name === null || DEPENDENCY_ROOT_FILES.has(name)) {
                if (name === null || name === 'node_modules') {
                    this.watchNodeModules(root, entry);
                }
                this.changed(root, entry);
            }
        });
        this.watchNodeModules(root, entry);
    }

    /** (Re)watches the top level of node_modules: created, removed and replaced by installs. */
    protected watchNodeModules(root: string, entry: RootWatch): void {
        entry.nodeModules?.close();
        entry.nodeModules = this.createWatcher(path.join(root, 'node_modules'), () => this.changed(root, entry));
    }

    protected createWatcher(dir: string, listener: (name: string | null) => void): FSWatcher | undefined {
        try {
            const watcher = watch(dir, { persistent: false }, (_event, name) => listener(typeof name === 'string' ? name : null));
            watcher.on('error', () => watcher.close());
            return watcher;
        } catch {
            // Missing folder (no node_modules yet): the root watcher sees it appear.
            return undefined;
        }
    }

    protected changed(root: string, entry: RootWatch): void {
        if (this.watches.get(root) !== entry) {
            return;
        }
        if (entry.timer) {
            clearTimeout(entry.timer);
        }
        entry.timer = setTimeout(() => {
            entry.timer = undefined;
            if (this.watches.get(root) === entry) {
                this.onChanged(root);
            }
        }, this.debounceMs);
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
        entry.root?.close();
        entry.nodeModules?.close();
    }
}
