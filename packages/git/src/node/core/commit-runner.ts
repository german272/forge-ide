import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GitCommitRequest, GitCommitResult } from '../../common/git-protocol.js';
import { buildPartialPatch, findStaleHunks } from '../../common/hunks.js';
import type { GitContent } from './content.js';
import { GitRunResult, combinedOutput, errorText } from './git-runner.js';
import type { GitRepositoryHandle } from './repository.js';

const HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg'];

/**
 * Commits exactly the selected files and hunks through a temporary index, so whatever the user staged
 * in a terminal stays as it was:
 *   1. GIT_INDEX_FILE=<tmp>; `git read-tree HEAD` (`--empty` in a repository without commits);
 *   2. whole files: `git add -A -- <paths>` (deletions, new files, both sides of renames);
 *   3. partial files: recompute `git diff -U0 HEAD -- path`, check the hunk ids (stale → refuse), apply only
 *      the selected hunks with `git apply --cached --unidiff-zero`;
 *   4. `git commit -F <file> [--amend] [--no-verify]` with the temporary index;
 *   5. the real index: `git reset -q -- <paths>` brings the committed paths to the new HEAD.
 */
export class CommitRunner {

    /** Commits started and not finished yet (queued or running); cancel() aborts them all. */
    protected readonly running = new Set<AbortController>();

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    async commit(request: GitCommitRequest): Promise<GitCommitResult> {
        if (!request.message.trim() && !request.amend) {
            return { ok: false, error: 'Empty commit message' };
        }
        if (request.files.length === 0 && !request.amend) {
            return { ok: false, error: 'No files selected to commit' };
        }
        const controller = new AbortController();
        this.running.add(controller);
        try {
            const result = await this.handle.write(() => this.doCommit(request, controller.signal), { refs: true });
            return controller.signal.aborted && !result.ok ? { ok: false, cancelled: true, error: 'Commit cancelled' } : result;
        } finally {
            this.running.delete(controller);
        }
    }

    /**
     * Stops the running commit: git and its hooks are killed, nothing is committed (the temporary index
     * goes away, the real index is untouched). A commit that already finished stays.
     */
    cancel(): void {
        for (const controller of this.running) {
            controller.abort();
        }
    }

    protected async doCommit(request: GitCommitRequest, signal: AbortSignal): Promise<GitCommitResult> {
        if (signal.aborted) {
            return { ok: false, cancelled: true, error: 'Commit cancelled' };
        }
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'forge-commit-'));
        try {
            const env = { GIT_INDEX_FILE: path.join(tempDir, 'index') };
            const run = (args: readonly string[], options: { input?: string; log?: 'full' | 'background' | 'none' } = {}): Promise<GitRunResult> =>
                this.handle.run(args, { env, input: options.input, log: options.log ?? 'full', signal });

            const head = await this.content.headOid();
            const readTree = await run(head ? ['read-tree', 'HEAD'] : ['read-tree', '--empty']);
            if (readTree.code !== 0) {
                return { ok: false, error: errorText(readTree) };
            }

            const wholePaths: string[] = [];
            const partial = request.files.filter(file => file.hunks !== undefined);
            for (const file of request.files) {
                if (file.hunks === undefined) {
                    wholePaths.push(file.path);
                    if (file.origPath !== undefined) {
                        wholePaths.push(file.origPath);
                    }
                }
            }
            if (wholePaths.length > 0) {
                const add = await run(['--literal-pathspecs', 'add', '-A', '--', ...wholePaths]);
                if (add.code !== 0) {
                    return { ok: false, error: errorText(add) };
                }
            }

            // Partial files: verify every requested hunk first, then apply.
            const patches: string[] = [];
            const stale: string[] = [];
            for (const file of partial) {
                const diff = await this.content.parsedFileDiff(file.path, 'HEAD');
                if (diff.binary || diff.newFile) {
                    // Hunks of binary / new files make no sense: commit the whole file.
                    wholePaths.push(file.path);
                    const add = await run(['--literal-pathspecs', 'add', '-A', '--', file.path]);
                    if (add.code !== 0) {
                        return { ok: false, error: errorText(add) };
                    }
                    continue;
                }
                const missing = findStaleHunks(diff.hunks, file.hunks ?? []);
                if (missing.length > 0) {
                    stale.push(...missing);
                    continue;
                }
                const patch = buildPartialPatch(file.path, diff.hunks, file.hunks ?? []);
                if (patch) {
                    patches.push(patch);
                }
            }
            if (stale.length > 0) {
                return { ok: false, staleHunks: stale, error: 'The file changed after the hunks were selected. Review the changes and try again.' };
            }
            for (const patch of patches) {
                const apply = await run(['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], { input: patch });
                if (apply.code !== 0) {
                    return { ok: false, error: errorText(apply) };
                }
            }

            const messageFile = path.join(tempDir, 'COMMIT_MSG');
            await fs.promises.writeFile(messageFile, request.message, 'utf8');
            const commitArgs = ['commit', '-F', messageFile];
            if (request.amend) {
                commitArgs.push('--amend');
                if (!request.message.trim()) {
                    commitArgs.splice(1, 2, '--no-edit');
                }
            }
            if (!request.runHooks) {
                commitArgs.push('--no-verify');
            }
            if (signal.aborted) {
                return { ok: false, cancelled: true, error: 'Commit cancelled' };
            }
            const commit = await run(commitArgs);
            if (signal.aborted && commit.code !== 0) {
                return { ok: false, cancelled: true, error: 'Commit cancelled' };
            }
            if (commit.code !== 0) {
                const output = combinedOutput(commit);
                const hookFailed = request.runHooks && !/nothing to commit|nothing added to commit|no changes added to commit/i.test(output)
                    && await this.hasCommitHooks();
                return { ok: false, error: output || errorText(commit), ...(hookFailed ? { hookFailed: true } : {}) };
            }

            // The committed paths in the real index now match the new HEAD; other staged work is untouched.
            const committedPaths = [...new Set([...wholePaths, ...partial.map(f => f.path)])];
            if (committedPaths.length > 0) {
                await this.handle.run(['--literal-pathspecs', 'reset', '-q', '--', ...committedPaths], { log: 'background' });
            }
            const oid = await this.content.headOid();
            return oid ? { ok: true, oid } : { ok: true };
        } finally {
            await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
    }

    protected async hasCommitHooks(): Promise<boolean> {
        const result = await this.handle.run(['rev-parse', '--git-path', 'hooks'], { log: 'none', readOnly: true });
        if (result.code !== 0) {
            return false;
        }
        const hooksDir = path.resolve(this.handle.root, result.stdout.trim());
        for (const hook of HOOKS) {
            try {
                await fs.promises.access(path.join(hooksDir, hook), fs.constants.X_OK);
                return true;
            } catch {
                // Not there / not executable.
            }
        }
        return false;
    }

    async headMessage(): Promise<string | undefined> {
        const result = await this.handle.read(['log', '-1', '--format=%B', 'HEAD'], { log: 'none' });
        return result.code === 0 ? result.stdout.replace(/\s+$/, '') : undefined;
    }
}
