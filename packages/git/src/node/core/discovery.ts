import * as fs from 'fs';
import * as path from 'path';
import type { GitRepository, GitRepositoryKind } from '../../common/git-protocol.js';
import { parseNulList } from '../../common/refs-parser.js';
import { runGit } from './git-runner.js';

/** Nested repositories are searched this deep below the project root. */
export const NESTED_SCAN_DEPTH = 4;
/** Upper bound of folders the scan visits (huge trees without ignore rules). */
export const NESTED_SCAN_MAX_DIRS = 5000;

const SKIPPED_FOLDERS = new Set(['node_modules']);

/** Maps paths git reports (physical, e.g. /private/var/…) back onto the path the project was opened with. */
export class PathMapper {

    constructor(readonly given: string, readonly real: string) { }

    static async create(root: string): Promise<PathMapper> {
        const given = path.resolve(root);
        let real = given;
        try {
            real = await fs.promises.realpath(given);
        } catch {
            // Missing folder: keep it as is.
        }
        return new PathMapper(given, real);
    }

    map(physical: string): string {
        const p = path.resolve(physical);
        if (this.given === this.real) {
            return p;
        }
        if (p === this.real || p.startsWith(this.real + path.sep)) {
            return this.given + p.substring(this.real.length);
        }
        if (this.real.startsWith(p + path.sep)) {
            return path.resolve(this.given, path.relative(this.real, p));
        }
        return p;
    }
}

async function toplevel(dir: string): Promise<{ root: string; gitDir: string } | undefined> {
    const result = await runGit({ cwd: dir, args: ['rev-parse', '--show-toplevel', '--absolute-git-dir'], readOnly: true, timeoutMs: 30_000 });
    if (result.code !== 0) {
        return undefined;
    }
    const [root, gitDir] = result.stdout.split('\n').map(line => line.trim());
    return root && gitDir ? { root, gitDir } : undefined;
}

async function hasDotGit(dir: string): Promise<boolean> {
    try {
        await fs.promises.lstat(path.join(dir, '.git'));
        return true;
    } catch {
        return false;
    }
}

/** Paths (relative to `repoRoot`) git ignores, from `git check-ignore --stdin -z`. */
async function ignoredOf(repoRoot: string, relativePaths: readonly string[]): Promise<Set<string>> {
    if (relativePaths.length === 0) {
        return new Set();
    }
    const result = await runGit({ cwd: repoRoot, args: ['check-ignore', '--stdin', '-z'], input: relativePaths.join('\0') + '\0', readOnly: true, timeoutMs: 30_000 });
    // Exit code 1 = nothing ignored.
    return new Set(result.code === 0 ? parseNulList(result.stdout) : []);
}

/** Initialized submodules of a repository (paths relative to its root), from `git submodule status --recursive`. */
export function parseSubmoduleStatus(output: string): string[] {
    const paths: string[] = [];
    for (const line of output.split('\n')) {
        if (!line || line.charAt(0) === '-') {
            continue;
        }
        const rest = line.substring(1);
        const space = rest.indexOf(' ');
        if (space < 0) {
            continue;
        }
        const pathAndDescribe = rest.substring(space + 1);
        const describe = /^(.*) \([^()]*\)$/.exec(pathAndDescribe);
        paths.push(describe ? describe[1] : pathAndDescribe);
    }
    return paths;
}

/**
 * Repositories of a project: the one containing the root (also when the project is a sub-folder of a
 * repository), repositories nested below it (depth ≤ 4, without node_modules, hidden and ignored folders),
 * and initialized submodules. The main repository comes first.
 */
export async function discoverRepositories(projectRoot: string): Promise<GitRepository[]> {
    const mapper = await PathMapper.create(projectRoot);
    const given = mapper.given;
    const found = new Map<string, { root: string; gitDir: string; kind: GitRepositoryKind }>();
    const main = await toplevel(given);
    let mainRoot: string | undefined;
    if (main) {
        mainRoot = mapper.map(main.root);
        found.set(mainRoot, { root: mainRoot, gitDir: mapper.map(main.gitDir), kind: 'main' });
    }

    // Nested repositories: breadth-first, level by level, so ignored folders are pruned per level.
    const candidates: string[] = [];
    let level: string[] = [given];
    let visited = 0;
    for (let depth = 1; depth <= NESTED_SCAN_DEPTH && level.length > 0 && visited < NESTED_SCAN_MAX_DIRS; depth++) {
        const children: string[] = [];
        await Promise.all(level.map(async dir => {
            let entries: fs.Dirent[];
            try {
                entries = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name)) {
                    children.push(path.join(dir, entry.name));
                }
            }
        }));
        visited += children.length;
        const repoFlags = await Promise.all(children.map(hasDotGit));
        const descend: string[] = [];
        children.forEach((child, index) => {
            // Repositories inside nested repositories are not searched (submodules come from git below).
            if (repoFlags[index]) {
                candidates.push(child);
            } else {
                descend.push(child);
            }
        });
        if (mainRoot && descend.length > 0) {
            const relative = descend.map(dir => path.relative(mainRoot!, dir).split(path.sep).join('/'));
            const ignored = await ignoredOf(mainRoot, relative.filter(r => r && !r.startsWith('..')));
            level = descend.filter((_dir, index) => !ignored.has(relative[index]));
        } else {
            level = descend;
        }
    }

    // Submodules (also deeper than the scan).
    const submodules = new Set<string>();
    if (mainRoot && await exists(path.join(mainRoot, '.gitmodules'))) {
        const result = await runGit({ cwd: mainRoot, args: ['submodule', 'status', '--recursive'], readOnly: true, timeoutMs: 60_000 });
        if (result.code === 0) {
            for (const relative of parseSubmoduleStatus(result.stdout)) {
                const absolute = path.join(mainRoot, relative);
                submodules.add(absolute);
                if (!candidates.includes(absolute) && await hasDotGit(absolute)) {
                    candidates.push(absolute);
                }
            }
        }
    }

    await Promise.all(candidates.map(async dir => {
        const repo = await toplevel(dir);
        if (!repo) {
            return;
        }
        const root = mapper.map(repo.root);
        if (root !== dir || found.has(root)) {
            return;
        }
        found.set(root, { root, gitDir: mapper.map(repo.gitDir), kind: submodules.has(root) ? 'submodule' : 'nested' });
    }));

    const repos = [...found.values()].map(repo => ({ ...repo, name: displayName(repo.root, repo.kind, given, mainRoot) }));
    repos.sort((a, b) => (a.kind === 'main' ? -1 : b.kind === 'main' ? 1 : a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
    return repos;
}

function displayName(root: string, kind: GitRepositoryKind, projectRoot: string, mainRoot: string | undefined): string {
    if (kind === 'main') {
        return path.basename(root);
    }
    for (const base of [projectRoot, mainRoot]) {
        if (base && root.startsWith(base + path.sep)) {
            return root.substring(base.length + 1).split(path.sep).join('/');
        }
    }
    return path.basename(root);
}

async function exists(file: string): Promise<boolean> {
    try {
        await fs.promises.access(file);
        return true;
    } catch {
        return false;
    }
}
