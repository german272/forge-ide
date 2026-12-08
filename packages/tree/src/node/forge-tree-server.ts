import { execFile } from 'child_process';
import { promises as fs, Dirent } from 'fs';
import * as path from 'path';
import { injectable } from '@theia/core/shared/inversify';
import { sortEntries } from '../common/natural-sort.js';
import { parsePorcelainV2 } from '../common/git-status.js';
import { DirListing, EntryKindCode, ForgeTreeServer, GitStatusSnapshot, ReadDirsOptions } from '../common/tree-protocol.js';

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

interface RunResult {
    readonly code: number;
    readonly stdout: string;
}

function runGit(cwd: string, args: string[]): Promise<RunResult> {
    return new Promise(resolve => {
        execFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, encoding: 'utf8', windowsHide: true },
            (error, stdout) => {
                const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
                resolve({ code, stdout: stdout ?? '' });
            });
    });
}

/**
 * Resolves a root-relative POSIX path to an absolute one; refuses paths that leave the root.
 */
export function resolveInside(root: string, relative: string): string | undefined {
    const absolute = path.resolve(root, ...relative.split('/').filter(segment => segment.length > 0));
    const normalizedRoot = path.resolve(root);
    if (absolute !== normalizedRoot && !absolute.startsWith(normalizedRoot + path.sep)) {
        return undefined;
    }
    return absolute;
}

@injectable()
export class ForgeTreeServerImpl implements ForgeTreeServer {

    /** In-flight and queued git runs per root: at most one running plus one pending. */
    protected readonly gitRuns = new Map<string, { running: Promise<GitStatusSnapshot>; next?: Promise<GitStatusSnapshot> }>();

    async readDirs(root: string, paths: string[], options?: ReadDirsOptions): Promise<DirListing[]> {
        return Promise.all(paths.map(relative => this.readDir(root, relative, options?.maxEntries)));
    }

    protected async readDir(root: string, relative: string, maxEntries?: number): Promise<DirListing> {
        const absolute = resolveInside(root, relative);
        if (!absolute) {
            return { path: relative, names: [], kinds: '', error: 'outside of the root' };
        }
        let dirents: Dirent[];
        try {
            dirents = await fs.readdir(absolute, { withFileTypes: true });
        } catch (error) {
            return { path: relative, names: [], kinds: '', error: (error as NodeJS.ErrnoException).code ?? String(error) };
        }
        if (maxEntries !== undefined && dirents.length > maxEntries) {
            return { path: relative, names: [], kinds: '', truncated: true };
        }
        const entries: { name: string; isDir: boolean }[] = new Array(dirents.length);
        const symlinks: number[] = [];
        for (let index = 0; index < dirents.length; index++) {
            const dirent = dirents[index];
            entries[index] = { name: dirent.name, isDir: dirent.isDirectory() };
            if (dirent.isSymbolicLink()) {
                symlinks.push(index);
            }
        }
        // Symlinks show as what they point to; broken links stay files.
        await Promise.all(symlinks.map(async index => {
            try {
                const stat = await fs.stat(path.join(absolute, entries[index].name));
                entries[index].isDir = stat.isDirectory();
            } catch {
                entries[index].isDir = false;
            }
        }));
        sortEntries(entries);
        const names: string[] = new Array(entries.length);
        let kinds = '';
        for (let index = 0; index < entries.length; index++) {
            names[index] = entries[index].name;
            kinds += entries[index].isDir ? EntryKindCode.Dir : EntryKindCode.File;
        }
        return { path: relative, names, kinds };
    }

    async stat(root: string, paths: string[]): Promise<string> {
        const kinds = await Promise.all(paths.map(async relative => {
            const absolute = resolveInside(root, relative);
            if (!absolute) {
                return EntryKindCode.Missing;
            }
            try {
                const stat = await fs.stat(absolute);
                return stat.isDirectory() ? EntryKindCode.Dir : EntryKindCode.File;
            } catch {
                return EntryKindCode.Missing;
            }
        }));
        return kinds.join('');
    }

    /**
     * Coalesces requests: while git runs for a root, every new request shares one follow-up run,
     * so a burst of file events costs at most two `git status` calls.
     */
    gitStatus(root: string): Promise<GitStatusSnapshot> {
        const state = this.gitRuns.get(root);
        if (!state) {
            const running = this.runGitStatus(root).finally(() => this.gitRuns.delete(root));
            this.gitRuns.set(root, { running });
            return running;
        }
        if (!state.next) {
            // Chained after the `finally` above: the follow-up starts a fresh run.
            state.next = state.running.then(() => this.gitStatus(root));
        }
        return state.next;
    }

    protected async runGitStatus(root: string): Promise<GitStatusSnapshot> {
        // --no-optional-locks: status must not rewrite .git/index, or the watcher would trigger it again.
        const prefix = await runGit(root, ['--no-optional-locks', 'rev-parse', '--show-prefix']);
        if (prefix.code !== 0) {
            return { repository: false, entries: [] };
        }
        const status = await runGit(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--ignored=matching', '--untracked-files=normal']);
        if (status.code !== 0) {
            return { repository: true, entries: [] };
        }
        return { repository: true, entries: parsePorcelainV2(status.stdout, prefix.stdout.trim()) };
    }
}
