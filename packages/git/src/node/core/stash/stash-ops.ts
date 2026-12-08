import type { GitChange, GitOperationResult } from '../../../common/git-protocol.js';
import type { GitStashEntry, GitStashRequest, GitStoppedResult, GitUnstashRequest } from '../../../common/git-advanced-protocol.js';
import { parseNameStatus, parseNulList } from '../../../common/refs-parser.js';
import { STASH_LIST_FORMAT, isValidStashRef, parseStashList } from '../../../common/stash/stash-parser.js';
import type { GitContent } from '../content.js';
import { GitRunResult, combinedOutput, errorText } from '../git-runner.js';
import type { GitRepositoryHandle } from '../repository.js';

/** Writes that may open an editor must never wait for one. */
const NO_EDITOR = { GIT_EDITOR: 'true' };

function result(run: GitRunResult, extra: Partial<GitStoppedResult> = {}): GitStoppedResult {
    const output = combinedOutput(run);
    return run.code === 0 ? { ok: true, output, ...extra } : { ok: false, output, error: errorText(run), ...extra };
}

function checkRef(ref: string): void {
    if (!isValidStashRef(ref)) {
        throw new Error(`Not a stash: ${ref}`);
    }
}

/** A valid new branch name as far as we can tell without git (git check-ref-format runs anyway). */
function checkBranchName(name: string): void {
    if (!name || name.startsWith('-') || /[\s~^:?*[\\]/.test(name)) {
        throw new Error(`Invalid branch name: ${name}`);
    }
}

/** git stash of one repository (stage 6, owner: Stash/Shelf). */
export class GitStashOps {

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    async getStashes(): Promise<GitStashEntry[]> {
        const run = await this.handle.read(['stash', 'list', '-z', `--format=${STASH_LIST_FORMAT}`], { log: 'none' });
        return run.code === 0 ? parseStashList(run.stdout) : [];
    }

    async stash(request: GitStashRequest): Promise<GitOperationResult> {
        const args = ['stash', 'push'];
        if (request.includeUntracked) {
            args.push('--include-untracked');
        }
        if (request.keepIndex) {
            args.push('--keep-index');
        }
        const message = request.message?.trim();
        if (message) {
            args.push('-m', message);
        }
        if (request.paths && request.paths.length > 0) {
            args.push('--', ...request.paths);
        }
        return this.handle.write(async () => {
            const run = await this.handle.run(request.paths && request.paths.length > 0 ? ['--literal-pathspecs', ...args] : args, { env: NO_EDITOR });
            if (run.code === 0 && /No local changes to save/i.test(run.stdout + run.stderr)) {
                return { ok: false, output: combinedOutput(run), error: 'No local changes to save' };
            }
            return result(run);
        }, { refs: true });
    }

    async unstash(request: GitUnstashRequest): Promise<GitStoppedResult> {
        checkRef(request.ref);
        const branch = request.branch?.trim();
        if (branch) {
            checkBranchName(branch);
        }
        const args = branch
            ? ['stash', 'branch', branch, request.ref]
            : ['stash', request.pop ? 'pop' : 'apply', ...(request.reinstateIndex ? ['--index'] : []), request.ref];
        return this.handle.write(async () => {
            const run = await this.handle.run(args, { env: NO_EDITOR });
            if (run.code === 0) {
                return result(run);
            }
            const conflicts = await this.conflicts();
            if (conflicts.length === 0) {
                return result(run);
            }
            const kept = request.pop || branch ? ' The stash was kept.' : '';
            return {
                ok: false,
                output: combinedOutput(run),
                error: `Unstash produced conflicts in ${conflicts.length} file(s).${kept}`,
                conflicts,
                stopped: 'conflicts'
            };
        }, { refs: true });
    }

    async dropStash(ref: string): Promise<GitOperationResult> {
        checkRef(ref);
        return this.handle.write(async () => result(await this.handle.run(['stash', 'drop', ref])), { refs: true, blocksStatus: false });
    }

    async clearStashes(): Promise<GitOperationResult> {
        return this.handle.write(async () => result(await this.handle.run(['stash', 'clear'])), { refs: true, blocksStatus: false });
    }

    /**
     * Files of a stash: tracked changes `ref^1..ref` (the working tree state against the base commit) plus
     * the untracked files stored in `ref^3` (stash -u), kind 'untracked'.
     */
    async getStashChanges(ref: string): Promise<GitChange[]> {
        checkRef(ref);
        const [diff, untrackedCommit] = await Promise.all([
            this.handle.read(['diff', '--name-status', '-z', '-M', '--no-color', '--no-ext-diff', `${ref}^1`, ref, '--'], { log: 'none' }),
            this.handle.read(['rev-parse', '--verify', '-q', `${ref}^3`], { log: 'none' })
        ]);
        const changes = diff.code === 0 ? parseNameStatus(diff.stdout) : [];
        if (untrackedCommit.code === 0) {
            const tree = await this.handle.read(['ls-tree', '-r', '-z', '--name-only', untrackedCommit.stdout.trim()], { log: 'none' });
            if (tree.code === 0) {
                for (const path of parseNulList(tree.stdout)) {
                    changes.push({ path, kind: 'untracked', xy: '??', staged: false, unstaged: true });
                }
            }
        }
        return changes.sort((a, b) => a.path.localeCompare(b.path));
    }

    protected async conflicts(): Promise<string[]> {
        const run = await this.handle.run(['diff', '--name-only', '--diff-filter=U', '-z'], { log: 'none', readOnly: true });
        return run.code === 0 ? parseNulList(run.stdout) : [];
    }
}
