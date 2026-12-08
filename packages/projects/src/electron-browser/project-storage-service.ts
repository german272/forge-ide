import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { WorkspaceStorageService } from '@theia/workspace/lib/browser/workspace-storage-service';
import { ProjectService } from './project-service.js';

/** Writes are batched for this long before they go to main (main writes state.json with its own 1 s debounce). */
const WRITE_DELAY_MS = 300;
/**
 * The project state arrives with `hello` over the IPC channel, which opens in the onStart phase of
 * the frontend. A read that would wait longer than this falls back to Theia's storage instead of
 * hanging the start (it would mean someone reads storage before onStart).
 */
const HELLO_TIMEOUT_MS = 10_000;

/**
 * StorageService of a project view: everything Theia and our packages keep in storage (shell layout,
 * expanded folders, terminals, …) lives in `~/.forge/projects/<id>/state.json`, owned by main.
 * The state is loaded once with `hello`, kept in memory, and changes are sent in batches.
 * A key that the project state does not have yet is read from Theia's workspace storage (stage 1–3
 * state in localStorage) and copied over.
 */
@injectable()
export class ProjectStorageService implements StorageService {

    @inject(ProjectService) protected readonly projects!: ProjectService;
    @inject(WorkspaceStorageService) protected readonly legacy!: WorkspaceStorageService;

    protected entries: Map<string, unknown> | undefined;
    protected ready!: Promise<void>;
    /** Keys already looked up in the legacy storage (found or not). */
    protected readonly migrated = new Set<string>();
    /** Changes not yet sent to main; `null` deletes the key. */
    protected readonly pending = new Map<string, unknown>();
    protected timer: number | undefined;
    protected flushing: Promise<void> = Promise.resolve();

    @postConstruct()
    protected init(): void {
        let timeout: number | undefined;
        const loaded = this.projects.hello().then(result => {
            this.entries = new Map(Object.entries(result.state));
        });
        const timedOut = new Promise<void>(resolve => {
            timeout = window.setTimeout(() => {
                if (!this.entries) {
                    console.warn('Forge: project state did not arrive in time; reading Theia storage meanwhile');
                }
                resolve();
            }, HELLO_TIMEOUT_MS);
        });
        this.ready = Promise.race([loaded, timedOut])
            .catch(error => console.error('Forge: could not load the project state', error))
            .finally(() => window.clearTimeout(timeout));
    }

    async setData<T>(key: string, data?: T): Promise<void> {
        await this.ready;
        // Stored as JSON like localStorage: later mutations of `data` by the caller do not leak in.
        const value = data === undefined ? undefined : this.clone(data);
        this.migrated.add(key);
        if (value === undefined) {
            this.entries?.delete(key);
            this.pending.set(key, null);
        } else {
            this.entries?.set(key, value);
            this.pending.set(key, value);
        }
        this.schedule();
    }

    getData<T>(key: string, defaultValue: T): Promise<T>;
    getData<T>(key: string): Promise<T | undefined>;
    async getData<T>(key: string, defaultValue?: T): Promise<T | undefined> {
        await this.ready;
        if (!this.entries) {
            // No project state (hello failed or is late): behave like before stage 4.
            return this.legacy.getData<T>(key, defaultValue);
        }
        if (this.entries.has(key)) {
            return this.clone(this.entries.get(key) as T);
        }
        if (!this.migrated.has(key)) {
            this.migrated.add(key);
            const old = await this.legacy.getData<T>(key);
            if (old !== undefined && !this.entries.has(key)) {
                const copy = this.clone(old);
                this.entries.set(key, copy);
                this.pending.set(key, copy);
                this.schedule();
                return old;
            }
        }
        return this.entries.has(key) ? this.clone(this.entries.get(key) as T) : defaultValue;
    }

    /** Sends pending changes now (before hibernation / window close, and from tests). */
    flush(): Promise<void> {
        if (this.timer !== undefined) {
            window.clearTimeout(this.timer);
            this.timer = undefined;
        }
        if (this.pending.size === 0) {
            return this.flushing;
        }
        const batch = Object.fromEntries(this.pending);
        this.pending.clear();
        // Keep batches in order.
        this.flushing = this.flushing
            .then(() => this.projects.setStateEntries(batch))
            .catch(error => console.error('Forge: could not store the project state', error));
        return this.flushing;
    }

    protected schedule(): void {
        if (this.timer === undefined) {
            this.timer = window.setTimeout(() => {
                this.timer = undefined;
                this.flush();
            }, WRITE_DELAY_MS);
        }
    }

    /** JSON round trip; undefined for values JSON cannot hold (like localStorage, which stores JSON). */
    protected clone<T>(value: T): T {
        const text = value === undefined ? undefined : JSON.stringify(value);
        return (text === undefined ? undefined : JSON.parse(text)) as T;
    }
}
