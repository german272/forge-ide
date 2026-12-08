import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Test helpers (used by *.spec.ts only): hermetic git — no system config, a temp HOME and global config
 * with a test identity, no credential helper — so tests never touch the user's config or keychain.
 */

let home: string | undefined;
const temps: string[] = [];

export function setupGitTestEnv(): string {
    if (home) {
        return home;
    }
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-git-home-'));
    const config = path.join(home, '.gitconfig');
    fs.writeFileSync(config, [
        '[user]', '\tname = Forge Test', '\temail = forge@test.invalid',
        '[init]', '\tdefaultBranch = main',
        '[commit]', '\tgpgsign = false',
        '[credential]', '\thelper = ',
        '[advice]', '\tdetachedHead = false',
        '[pull]', '\trebase = false',
        ''
    ].join('\n'));
    process.env.HOME = home;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = config;
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
    delete process.env.GIT_INDEX_FILE;
    return home;
}

export function tempDir(prefix: string = 'forge-git-spec-'): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    temps.push(dir);
    return dir;
}

export function cleanupTemps(): void {
    for (const dir of temps.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

export function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
}

export function initRepo(dir: string = tempDir()): string {
    setupGitTestEnv();
    git(dir, 'init', '-q');
    return dir;
}

export function writeFile(root: string, relative: string, content: string): void {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

export function readFile(root: string, relative: string): string {
    return fs.readFileSync(path.join(root, ...relative.split('/')), 'utf8');
}

export function commitAll(root: string, message: string): void {
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', message);
}

/** Polls until `check` is true (watcher tests). */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs: number = 5000, what: string = 'condition'): Promise<void> {
    const started = Date.now();
    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}
