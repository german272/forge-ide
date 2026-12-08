import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GitOperation, GitOperationResult } from '../../../common/git-protocol.js';
import type { GitInteractiveRebaseRequest, GitRebasePlan, GitResetMode, GitStoppedResult } from '../../../common/git-advanced-protocol.js';
import { parseNulList } from '../../../common/refs-parser.js';
import { MAX_REBASE_COMMITS, REBASE_PLAN_FORMAT, parseRebasePlanLog, planCommitsBlocked } from '../../../common/rewrite/rebase-plan.js';
import { buildRebaseTodo, shellQuote, validateRebaseEntries } from '../../../common/rewrite/rebase-todo.js';
import type { GitContent } from '../content.js';
import { GitRunResult, combinedOutput, errorText } from '../git-runner.js';
import { GitRepositoryHandle, detectOperation } from '../repository.js';

/** Never let git wait for an editor (gitEnv sets it too; explicit for the operations that commit). */
const NO_EDITOR_ENV: Readonly<Record<string, string>> = { GIT_EDITOR: 'true' };

/** Folder in the git dir with the messages the `exec git commit --amend -F` lines of our rebase read. */
export const REBASE_MESSAGES_FOLDER = 'forge-rebase';

const RESET_MODES: readonly GitResetMode[] = ['soft', 'mixed', 'hard', 'keep'];

const OPERATION_NAMES: Readonly<Record<GitOperation, string>> = {
    merge: 'A merge', rebase: 'A rebase', 'cherry-pick': 'A cherry-pick', revert: 'A revert', bisect: 'A bisect'
};

function result(run: GitRunResult, extra: Partial<GitStoppedResult> = {}): GitStoppedResult {
    const output = combinedOutput(run);
    return run.code === 0
        ? { ok: true, output, ...extra }
        : { ok: false, output, error: errorText(run), ...extra };
}

function failure(error: string): GitStoppedResult {
    return { ok: false, output: '', error };
}

/** A revision argument from the frontend: never an option, no whitespace. */
function isSafeRev(value: string): boolean {
    return value.length > 0 && !value.startsWith('-') && !/[\s\0]/.test(value);
}

/** Merges the outputs of several runs into the last run's result. */
function mergedRun(runs: readonly GitRunResult[]): GitRunResult {
    const last = runs[runs.length - 1];
    return {
        ...last,
        stdout: runs.map(r => r.stdout).filter(Boolean).join(''),
        stderr: runs.map(r => r.stderr).filter(Boolean).join(''),
        durationMs: runs.reduce((sum, r) => sum + r.durationMs, 0)
    };
}

/**
 * Cherry-pick, revert, reset, interactive rebase and continue / abort / skip of the operation in progress
 * (stage 6, docs/stage6-design.md «Rewrite»). Every write goes through the repository's write queue with
 * GIT_EDITOR=true; results of operations that can stop half-way carry `stopped` and the conflict list.
 */
export class GitRewriteOps {

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    protected get gitDir(): string {
        return this.handle.repo.gitDir;
    }

    // -----------------------------------------------------------------------------------------------------
    // Cherry-pick, revert, reset

    /** `oids` newest first (as selected in the Log): applied oldest first. */
    async cherryPick(oids: readonly string[]): Promise<GitStoppedResult> {
        return this.handle.write(async () => {
            const resolved = await this.resolveCommits(oids);
            if (typeof resolved === 'string') {
                return failure(resolved);
            }
            const runs = [await this.handle.run(['cherry-pick', ...[...resolved].reverse()], { env: NO_EDITOR_ENV })];
            // A commit whose changes are already here stops as «now empty»: skip it like WebStorm does.
            for (let i = 0; i < resolved.length && await this.isEmptyPickStop(runs[runs.length - 1]); i++) {
                runs.push(await this.handle.run(['cherry-pick', '--skip'], { env: NO_EDITOR_ENV }));
            }
            return this.stoppedResult(mergedRun(runs));
        }, { refs: true });
    }

    /** `oids` newest first (as selected in the Log): reverted newest first, so later changes go first. */
    async revert(oids: readonly string[]): Promise<GitStoppedResult> {
        return this.handle.write(async () => {
            const resolved = await this.resolveCommits(oids);
            if (typeof resolved === 'string') {
                return failure(resolved);
            }
            return this.stoppedResult(await this.handle.run(['revert', '--no-edit', ...resolved], { env: NO_EDITOR_ENV }));
        }, { refs: true });
    }

    async reset(ref: string, mode: GitResetMode): Promise<GitOperationResult> {
        if (!RESET_MODES.includes(mode)) {
            return failure(`Unknown reset mode: ${String(mode)}`);
        }
        return this.handle.write(async () => {
            const target = await this.resolveCommit(ref);
            if (!target) {
                return failure(`Unknown revision: ${ref}`);
            }
            return result(await this.handle.run(['reset', `--${mode}`, target], { env: NO_EDITOR_ENV }));
        }, { refs: true });
    }

    // -----------------------------------------------------------------------------------------------------
    // Interactive rebase

    async getRebasePlan(oid: string): Promise<GitRebasePlan> {
        const repo = this.handle.root;
        const target = await this.resolveCommit(oid, true);
        if (!target) {
            return { repo, commits: [], blocked: `Unknown commit: ${oid}` };
        }
        const [operation, headRef, ancestor, parent] = await Promise.all([
            detectOperation(this.gitDir),
            this.handle.read(['symbolic-ref', '-q', 'HEAD'], { log: 'none' }),
            this.handle.read(['merge-base', '--is-ancestor', target, 'HEAD'], { log: 'none' }),
            this.handle.read(['rev-parse', '--verify', '-q', `${target}^`], { log: 'none' })
        ]);
        const upstream = parent.code === 0 ? parent.stdout.trim() : undefined;
        const blocked = operation ? `${OPERATION_NAMES[operation]} is in progress` :
            headRef.code !== 0 ? 'HEAD is detached: check out a branch first' :
                ancestor.code !== 0 ? 'The commit is not in the current branch' : undefined;
        if (blocked) {
            return { repo, upstream, commits: [], blocked };
        }
        const range = upstream ? [`${upstream}..HEAD`] : ['HEAD'];
        const count = await this.handle.read(['rev-list', '--count', ...range, '--'], { log: 'none' });
        const total = Number(count.stdout.trim());
        if (count.code !== 0 || !Number.isFinite(total)) {
            return { repo, upstream, commits: [], blocked: errorText(count) };
        }
        if (total > MAX_REBASE_COMMITS) {
            return { repo, upstream, commits: [], blocked: `Too many commits to rebase interactively (${total}, at most ${MAX_REBASE_COMMITS})` };
        }
        const log = await this.handle.read(['log', '-z', '--reverse', `--format=${REBASE_PLAN_FORMAT}`, ...range, '--'], { log: 'none' });
        if (log.code !== 0) {
            return { repo, upstream, commits: [], blocked: errorText(log) };
        }
        const commits = parseRebasePlanLog(log.stdout);
        if (commits.length > 0) {
            commits[commits.length - 1] = { ...commits[commits.length - 1], isHead: true };
        }
        const mergeBlocked = planCommitsBlocked(commits);
        return { repo, upstream, commits, ...(mergeBlocked ? { blocked: mergeBlocked } : {}) };
    }

    async interactiveRebase(request: GitInteractiveRebaseRequest): Promise<GitStoppedResult> {
        return this.handle.write(async () => {
            const operation = await detectOperation(this.gitDir);
            if (operation) {
                return failure(`${OPERATION_NAMES[operation]} is in progress`);
            }
            const headRef = await this.handle.run(['symbolic-ref', '-q', 'HEAD'], { log: 'none', readOnly: true });
            if (headRef.code !== 0) {
                return failure('HEAD is detached: check out a branch first');
            }
            let upstream: string | undefined;
            if (request.upstream !== undefined) {
                upstream = await this.resolveCommit(request.upstream);
                if (!upstream) {
                    return failure(`Unknown revision: ${request.upstream}`);
                }
            }
            const list = await this.handle.run(['rev-list', '--reverse', '--parents', upstream ? `${upstream}..HEAD` : 'HEAD', '--'],
                { log: 'none', readOnly: true });
            if (list.code !== 0) {
                return failure(errorText(list));
            }
            const rows = list.stdout.split('\n').filter(Boolean).map(line => line.split(' '));
            if (rows.some(row => row.length > 2)) {
                return failure('The range contains merge commits: interactive rebase of merge commits is not supported');
            }
            const invalid = validateRebaseEntries(rows.map(row => row[0]), request.entries);
            if (invalid) {
                return failure(invalid);
            }
            const messagesDir = path.join(this.gitDir, REBASE_MESSAGES_FOLDER);
            await fs.promises.rm(messagesDir, { recursive: true, force: true });
            await fs.promises.mkdir(messagesDir, { recursive: true });
            const script = buildRebaseTodo(request.entries, name => path.join(messagesDir, name));
            for (const message of script.messages) {
                await fs.promises.writeFile(path.join(messagesDir, message.name), message.text);
            }
            const todoDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'forge-rebase-todo-'));
            let run: GitRunResult;
            try {
                const todoFile = path.join(todoDir, 'git-rebase-todo');
                await fs.promises.writeFile(todoFile, script.todo);
                // git runs the sequence editor through the shell with the todo path appended: `cp <ours> <todo>`.
                const env = { ...NO_EDITOR_ENV, GIT_SEQUENCE_EDITOR: `cp ${shellQuote(todoFile)}` };
                run = await this.handle.run(['rebase', '-i', '--autostash', '--no-autosquash', upstream ?? '--root'], { env });
            } finally {
                await fs.promises.rm(todoDir, { recursive: true, force: true });
            }
            return this.stoppedResult(run);
        }, { refs: true });
    }

    // -----------------------------------------------------------------------------------------------------
    // Continue / abort / skip

    async continueOperation(): Promise<GitStoppedResult> {
        return this.handle.write(async () => {
            const operation = await this.currentOperation();
            if (operation === undefined || operation === 'bisect') {
                return failure('No merge, rebase, cherry-pick or revert is in progress');
            }
            const conflicts = await this.conflicts();
            if (conflicts.length > 0) {
                return { ok: false, output: '', error: 'Resolve the conflicts first', conflicts, stopped: 'conflicts' };
            }
            const args = operation === 'merge' ? ['commit', '--no-edit'] : [operation, '--continue'];
            return this.stoppedResult(await this.handle.run(args, { env: NO_EDITOR_ENV }));
        }, { refs: true });
    }

    async abortOperation(): Promise<GitOperationResult> {
        return this.handle.write(async () => {
            const operation = await this.currentOperation();
            if (operation === undefined) {
                return failure('No operation is in progress');
            }
            const run = await this.handle.run(operation === 'bisect' ? ['bisect', 'reset'] : [operation, '--abort'], { env: NO_EDITOR_ENV });
            return this.stoppedResult(run);
        }, { refs: true });
    }

    async skipOperation(): Promise<GitStoppedResult> {
        return this.handle.write(async () => {
            const operation = await this.currentOperation();
            if (operation !== 'rebase' && operation !== 'cherry-pick' && operation !== 'revert') {
                return failure(operation === 'merge' ? 'A merge cannot be skipped' : 'No rebase, cherry-pick or revert is in progress');
            }
            return this.stoppedResult(await this.handle.run([operation, '--skip'], { env: NO_EDITOR_ENV }));
        }, { refs: true });
    }

    // -----------------------------------------------------------------------------------------------------
    // Helpers

    protected currentOperation(): Promise<GitOperation | undefined> {
        return detectOperation(this.gitDir);
    }

    /**
     * Result of a command that may leave an operation in progress: with conflicts → stopped 'conflicts';
     * in progress without conflicts (rebase `edit`, a failed `exec`) → stopped 'edit'. When nothing is in
     * progress any more, our rebase message folder is removed.
     */
    protected async stoppedResult(run: GitRunResult): Promise<GitStoppedResult> {
        const operation = await this.currentOperation();
        if (operation === undefined || operation === 'bisect') {
            await fs.promises.rm(path.join(this.gitDir, REBASE_MESSAGES_FOLDER), { recursive: true, force: true }).catch(() => undefined);
            return result(run);
        }
        const conflicts = await this.conflicts();
        if (conflicts.length > 0) {
            return { ...result(run), ok: false, error: run.code === 0 ? 'Stopped with conflicts' : errorText(run), conflicts, stopped: 'conflicts' };
        }
        return result(run, { stopped: 'edit' });
    }

    protected async isEmptyPickStop(run: GitRunResult): Promise<boolean> {
        if (run.code === 0 || !/cherry-pick is now empty/.test(`${run.stderr}\n${run.stdout}`)) {
            return false;
        }
        return await this.currentOperation() === 'cherry-pick' && (await this.conflicts()).length === 0;
    }

    async conflicts(): Promise<string[]> {
        const run = await this.handle.run(['diff', '--name-only', '--diff-filter=U', '-z'], { log: 'none', readOnly: true });
        return run.code === 0 ? parseNulList(run.stdout) : [];
    }

    /** Full commit id of a revision, or undefined. `queued` = a queued read (outside a write task). */
    protected async resolveCommit(rev: string, queued = false): Promise<string | undefined> {
        if (!isSafeRev(rev)) {
            return undefined;
        }
        const args = ['rev-parse', '--verify', '-q', `${rev}^{commit}`];
        const run = queued ? await this.handle.read(args, { log: 'none' }) : await this.handle.run(args, { log: 'none', readOnly: true });
        return run.code === 0 ? run.stdout.trim() : undefined;
    }

    /** Full ids in the given order, or an error message. */
    protected async resolveCommits(oids: readonly string[]): Promise<string[] | string> {
        if (oids.length === 0) {
            return 'No commits selected';
        }
        const resolved: string[] = [];
        for (const oid of oids) {
            const full = await this.resolveCommit(oid);
            if (!full) {
                return `Unknown commit: ${oid}`;
            }
            resolved.push(full);
        }
        return resolved;
    }
}
