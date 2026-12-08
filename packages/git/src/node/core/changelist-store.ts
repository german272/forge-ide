import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GitChangelistsData } from '../../common/git-protocol.js';
import { validateChangelists } from '../../common/changelists.js';

export const CHANGELISTS_WRITE_DELAY_MS = 500;

/** Project ids are uuids; never let one escape the projects folder (same rule as ForgeHome of @forge/projects). */
export function safeProjectSegment(id: string): string {
    return id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_';
}

export function forgeHomeDir(): string {
    return process.env.FORGE_HOME || path.join(os.homedir(), '.forge');
}

let tmpCounter = 0;

async function writeFileAtomic(file: string, content: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    await fs.promises.writeFile(tmp, content, 'utf8');
    await fs.promises.rename(tmp, file);
}

function writeFileAtomicSync(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
}

/**
 * Changelists per project in `<FORGE_HOME or ~/.forge>/projects/<projectId>/changelists.json`. Reads are
 * validated; writes are debounced (500 ms) and atomic (tmp + rename); the latest data is served from memory.
 */
export class ChangelistStore {

    protected readonly cache = new Map<string, GitChangelistsData | undefined>();
    protected readonly dirty = new Set<string>();
    protected timer: ReturnType<typeof setTimeout> | undefined;
    protected writing: Promise<void> = Promise.resolve();

    constructor(protected readonly baseDir: string = forgeHomeDir(), protected readonly delayMs: number = CHANGELISTS_WRITE_DELAY_MS) { }

    filePath(projectId: string): string {
        return path.join(this.baseDir, 'projects', safeProjectSegment(projectId), 'changelists.json');
    }

    async get(projectId: string): Promise<GitChangelistsData | undefined> {
        if (this.cache.has(projectId)) {
            return this.cache.get(projectId);
        }
        let data: GitChangelistsData | undefined;
        try {
            data = validateChangelists(JSON.parse(await fs.promises.readFile(this.filePath(projectId), 'utf8')));
        } catch {
            data = undefined;
        }
        if (!this.cache.has(projectId)) {
            this.cache.set(projectId, data);
        }
        return this.cache.get(projectId);
    }

    /** Stores the data (validated; invalid data is refused with an error). */
    async save(projectId: string, data: GitChangelistsData): Promise<void> {
        const valid = validateChangelists(data);
        if (!valid) {
            throw new Error('Invalid changelists data');
        }
        this.cache.set(projectId, valid);
        this.dirty.add(projectId);
        if (this.timer === undefined) {
            this.timer = setTimeout(() => {
                this.timer = undefined;
                this.writing = this.writing.then(() => this.writeDirty()).catch(error => console.error('Forge git: cannot write changelists', error));
            }, this.delayMs);
        }
    }

    /** Writes everything pending now. */
    async flush(): Promise<void> {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.writing = this.writing.then(() => this.writeDirty());
        await this.writing;
    }

    protected async writeDirty(): Promise<void> {
        const ids = [...this.dirty];
        this.dirty.clear();
        await Promise.all(ids.map(async id => {
            const data = this.cache.get(id);
            if (data) {
                await writeFileAtomic(this.filePath(id), JSON.stringify(data, undefined, 1));
            }
        }));
    }

    /** Synchronous flush (backend shutdown). */
    dispose(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        for (const id of [...this.dirty]) {
            const data = this.cache.get(id);
            if (data) {
                try {
                    writeFileAtomicSync(this.filePath(id), JSON.stringify(data, undefined, 1));
                } catch (error) {
                    console.error('Forge git: cannot write changelists', error);
                }
            }
        }
        this.dirty.clear();
    }
}
