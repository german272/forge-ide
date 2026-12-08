import { createHash, randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

export function sha1(data: Uint8Array | string): string {
    return createHash('sha1').update(data).digest('hex');
}

export function isNotFound(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** Suffix of temporary files (leftovers of a crash are removed by the cleanup). */
export const TEMP_SUFFIX = '.tmp';

/** Writes `file` through a temporary file and a rename: readers see the old or the new content, never a mix. */
export async function writeFileAtomic(file: string, data: Uint8Array | string): Promise<void> {
    const temp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}${TEMP_SUFFIX}`;
    try {
        await fs.writeFile(temp, data);
        await fs.rename(temp, file);
    } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw error;
    }
}

/** File contents, or undefined when the file does not exist. */
export async function readIfExists(file: string): Promise<Buffer | undefined> {
    try {
        return await fs.readFile(file);
    } catch (error) {
        if (isNotFound(error)) {
            return undefined;
        }
        throw error;
    }
}

/** Entries of a directory, or none when it does not exist or is not a directory. */
export async function listDir(dir: string): Promise<string[]> {
    try {
        return await fs.readdir(dir);
    } catch (error) {
        if (isNotFound(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') {
            return [];
        }
        throw error;
    }
}

/** `mkdir -p` that remembers the directories it already made. */
export class DirMaker {

    protected readonly made = new Set<string>();

    async ensure(dir: string): Promise<void> {
        if (this.made.has(dir)) {
            return;
        }
        await fs.mkdir(dir, { recursive: true });
        this.made.add(dir);
    }

    async ensureParent(file: string): Promise<void> {
        return this.ensure(path.dirname(file));
    }
}
