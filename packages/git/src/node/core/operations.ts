import * as fs from 'fs';
import type {
    GitBranches, GitChange, GitCheckoutRequest, GitOperationResult, GitOutgoing, GitOutgoingRequest, GitPullRequest, GitPushRequest, GitRef, GitRemote
} from '../../common/git-protocol.js';
import {
    FOR_EACH_REF_FORMAT, LOG_SUMMARY_FORMAT, parseForEachRef, parseLogSummaries, parseNameStatus, parseNulList, parseRecentBranches, parseRemotes
} from '../../common/refs-parser.js';
import type { AskpassSession } from './askpass.js';
import { GitRunResult, combinedOutput, errorText } from './git-runner.js';
import { resolveInRepo } from './content.js';
import { sshKeychainEnv } from './ssh-keychain.js';
import type { GitRepositoryHandle, RunOptions } from './repository.js';

export const MAX_OUTGOING = 500;
export const MAX_RECENT_BRANCHES = 5;
/** A background fetch never prompts; this bounds a hanging network so it does not hold the write queue. */
export const BACKGROUND_FETCH_TIMEOUT_MS = 2 * 60 * 1000;

/** Opens an askpass session for one network command (background = never prompts). */
export type AskpassFactory = (onPrompt: (prompt: string, answered: boolean) => void) => Promise<AskpassSession>;

function result(run: GitRunResult, extra: Partial<GitOperationResult> = {}): GitOperationResult {
    const output = combinedOutput(run);
    return run.code === 0
        ? { ok: true, output, ...extra }
        : { ok: false, output, error: errorText(run), ...extra };
}

/** Branches, remotes, checkout, merge, rebase, push, pull, fetch, rollback and add of one repository. */
export class GitOperations {

    constructor(protected readonly handle: GitRepositoryHandle) { }

    protected get root(): string {
        return this.handle.root;
    }

    async getBranches(): Promise<GitBranches> {
        const [refs, reflog] = await Promise.all([
            this.handle.read(['for-each-ref', `--format=${FOR_EACH_REF_FORMAT}`, 'refs/heads', 'refs/remotes'], { log: 'none' }),
            this.handle.read(['log', '-g', '--format=%gs', '-n', '300', 'HEAD', '--'], { log: 'none' })
        ]);
        const all = refs.code === 0 ? parseForEachRef(refs.stdout) : [];
        const local = all.filter(r => r.type === 'local');
        const remote = all.filter(r => r.type === 'remote');
        const current = local.find(r => r.current)?.name;
        const localNames = new Set(local.map(r => r.name));
        const recent = reflog.code === 0
            ? parseRecentBranches(reflog.stdout).filter(name => name !== current && localNames.has(name)).slice(0, MAX_RECENT_BRANCHES)
            : [];
        return { repo: this.root, current, recent, local, remote };
    }

    async getRemotes(): Promise<GitRemote[]> {
        const remotes = await this.handle.read(['remote', '-v'], { log: 'none' });
        return remotes.code === 0 ? parseRemotes(remotes.stdout) : [];
    }

    async hasRemotes(): Promise<boolean> {
        const remotes = await this.handle.read(['remote'], { log: 'none' });
        return remotes.code === 0 && remotes.stdout.trim().length > 0;
    }

    protected async refExists(fullName: string): Promise<boolean> {
        const run = await this.handle.read(['show-ref', '--verify', '--quiet', fullName], { log: 'none' });
        return run.code === 0;
    }

    protected async remoteNames(): Promise<string[]> {
        const remotes = await this.handle.read(['remote'], { log: 'none' });
        return remotes.code === 0 ? remotes.stdout.split('\n').map(r => r.trim()).filter(Boolean) : [];
    }

    async checkout(request: GitCheckoutRequest): Promise<GitOperationResult> {
        return this.handle.write(async () => {
            if (request.newBranch) {
                return result(await this.handle.run(['checkout', '-b', request.newBranch, request.ref, '--']));
            }
            const isLocal = await this.refExists(`refs/heads/${request.ref}`);
            if (!isLocal && await this.refExists(`refs/remotes/${request.ref}`)) {
                // A remote branch: check out (or create) the local branch tracking it.
                const remote = (await this.remoteNames()).find(name => request.ref.startsWith(`${name}/`));
                const localName = remote ? request.ref.substring(remote.length + 1) : request.ref.substring(request.ref.indexOf('/') + 1);
                if (await this.refExists(`refs/heads/${localName}`)) {
                    return result(await this.handle.run(['checkout', localName, '--']));
                }
                return result(await this.handle.run(['checkout', '-b', localName, '--track', request.ref, '--']));
            }
            return result(await this.handle.run(['checkout', request.ref, '--']));
        }, { refs: true });
    }

    async createBranch(name: string, startPoint: string, checkout: boolean): Promise<GitOperationResult> {
        return this.handle.write(async () => result(await this.handle.run(
            checkout ? ['checkout', '-b', name, startPoint || 'HEAD', '--'] : ['branch', name, startPoint || 'HEAD'])), { refs: true, blocksStatus: checkout });
    }

    async renameBranch(oldName: string, newName: string): Promise<GitOperationResult> {
        return this.handle.write(async () => result(await this.handle.run(['branch', '-m', oldName, newName])), { refs: true });
    }

    async deleteBranch(name: string, options: { readonly force: boolean; readonly remote?: boolean }, askpass: AskpassFactory): Promise<GitOperationResult> {
        if (options.remote) {
            const remote = (await this.remoteNames()).find(r => name.startsWith(`${r}/`));
            if (!remote) {
                return { ok: false, output: '', error: `No remote for ${name}` };
            }
            const branch = name.substring(remote.length + 1);
            return this.network(['push', remote, '--delete', branch], askpass, { refs: true, blocksStatus: false });
        }
        return this.handle.write(async () => result(await this.handle.run(['branch', options.force ? '-D' : '-d', name])), { refs: true, blocksStatus: false });
    }

    async merge(ref: string): Promise<GitOperationResult> {
        return this.handle.write(async () => this.withConflicts(await this.handle.run(['merge', '--no-edit', ref])), { refs: true });
    }

    async rebase(onto: string): Promise<GitOperationResult> {
        return this.handle.write(async () => this.withConflicts(await this.handle.run(['rebase', onto])), { refs: true });
    }

    protected async withConflicts(run: GitRunResult, extra: Partial<GitOperationResult> = {}): Promise<GitOperationResult> {
        if (run.code === 0) {
            return result(run, extra);
        }
        const conflicts = await this.conflicts();
        return result(run, conflicts.length > 0 ? { ...extra, conflicts } : extra);
    }

    async conflicts(): Promise<string[]> {
        const run = await this.handle.run(['diff', '--name-only', '--diff-filter=U', '-z'], { log: 'none', readOnly: true });
        return run.code === 0 ? parseNulList(run.stdout) : [];
    }

    async diffRefs(from: string, to: string): Promise<GitChange[]> {
        const run = await this.handle.read(['diff', '--name-status', '-z', '--no-color', '--no-ext-diff', '-M', `${from}...${to}`, '--'], { log: 'none' });
        return run.code === 0 ? parseNameStatus(run.stdout) : [];
    }

    async getOutgoing(request: GitOutgoingRequest): Promise<GitOutgoing> {
        const remoteRef = `refs/remotes/${request.remote}/${request.remoteBranch}`;
        const exists = await this.refExists(remoteRef);
        const range = exists
            ? [`${remoteRef}..refs/heads/${request.branch}`]
            : [`refs/heads/${request.branch}`, '--not', `--remotes=${request.remote}`];
        const run = await this.handle.read(['log', '-z', `--format=${LOG_SUMMARY_FORMAT}`, '-n', String(MAX_OUTGOING), ...range, '--'], { log: 'none' });
        return { commits: run.code === 0 ? parseLogSummaries(run.stdout) : [], newBranch: !exists };
    }

    async push(request: GitPushRequest, askpass: AskpassFactory): Promise<GitOperationResult> {
        const args = ['push'];
        if (request.force === 'with-lease') {
            args.push('--force-with-lease');
        }
        if (request.setUpstream) {
            args.push('--set-upstream');
        }
        if (request.tags) {
            args.push('--tags');
        }
        args.push(request.remote, `refs/heads/${request.branch}:refs/heads/${request.remoteBranch}`);
        return this.network(args, askpass, { refs: true, blocksStatus: false, refreshStatus: true });
    }

    async pull(request: GitPullRequest, askpass: AskpassFactory): Promise<GitOperationResult> {
        // --autostash: local changes are stashed and re-applied (stage 5 gap: pull refused with a dirty tree).
        const args = ['pull', request.mode === 'rebase' ? '--rebase' : '--no-rebase', '--autostash'];
        if (request.remote) {
            args.push(request.remote);
            if (request.remoteBranch) {
                args.push(request.remoteBranch);
            }
        }
        return this.network(args, askpass, { refs: true, blocksStatus: true }, true);
    }

    async fetch(askpass: AskpassFactory, background: boolean): Promise<GitOperationResult> {
        return this.network(['fetch', '--all', '--prune'], askpass, { refs: true, blocksStatus: false, refreshStatus: true }, false, background,
            background ? BACKGROUND_FETCH_TIMEOUT_MS : undefined);
    }

    /** A network command under the write queue with an askpass session; `cancelled` when the user cancelled a prompt. */
    protected async network(args: string[], askpass: AskpassFactory, writeOptions: { refs: boolean; blocksStatus: boolean; refreshStatus?: boolean },
        conflicts = false, background = false, timeoutMs?: number): Promise<GitOperationResult> {
        const sshEnv = await this.sshEnv();
        return this.handle.write(async () => {
            let entryId: number | undefined;
            const session = await askpass((prompt, answered) => {
                if (entryId !== undefined) {
                    this.handle.consoleInfo(entryId, answered ? `Credentials provided for: ${prompt.trim()}` : `Authentication cancelled: ${prompt.trim()}`);
                }
            });
            try {
                const options: RunOptions = { env: { ...sshEnv, ...session.env }, log: background ? 'background' : 'full', timeoutMs, onConsoleEntry: id => { entryId = id; } };
                const run = await this.handle.run(args, options);
                const extra: Partial<GitOperationResult> = session.cancelled ? { cancelled: true } : {};
                return conflicts ? this.withConflicts(run, extra) : result(run, extra);
            } finally {
                session.dispose();
            }
        }, writeOptions);
    }

    /** ssh remembers key passphrases (agent + macOS Keychain) unless the user configured their own ssh command. */
    protected async sshEnv(): Promise<Record<string, string>> {
        const configured = await this.handle.read(['config', '--get', 'core.sshCommand'], { log: 'none' });
        return sshKeychainEnv(process.env, configured.code === 0 ? configured.stdout : '');
    }

    /**
     * Rollback to HEAD: tracked files restored in index and working tree; files added to the index are
     * unstaged (and deleted with `deleteAdded`); untracked files are deleted only with `deleteAdded`;
     * a rename is undone (old path restored, new path removed).
     */
    async rollback(paths: readonly string[], kinds: ReadonlyMap<string, GitChange>, hasHead: boolean, deleteAdded: boolean): Promise<GitOperationResult> {
        return this.handle.write(async () => {
            const restore = new Set<string>();
            const unstage = new Set<string>();
            const remove = new Set<string>();
            for (const p of paths) {
                const change = kinds.get(p);
                const kind = change?.kind ?? 'modified';
                if (kind === 'untracked') {
                    if (deleteAdded) {
                        remove.add(p);
                    }
                } else if (kind === 'added' || !hasHead) {
                    unstage.add(p);
                    if (deleteAdded) {
                        remove.add(p);
                    }
                } else if ((kind === 'renamed' || kind === 'copied') && change?.origPath !== undefined) {
                    unstage.add(p);
                    if (kind === 'renamed') {
                        restore.add(change.origPath);
                    }
                    remove.add(p);
                } else {
                    restore.add(p);
                }
            }
            const runs: GitRunResult[] = [];
            if (unstage.size > 0) {
                runs.push(await this.handle.run(['--literal-pathspecs', 'rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...unstage]));
            }
            if (restore.size > 0) {
                runs.push(await this.handle.run(['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...restore]));
            }
            for (const p of remove) {
                await fs.promises.rm(resolveInRepo(this.root, p), { recursive: true, force: true });
            }
            const failed = runs.find(r => r.code !== 0);
            const output = combinedOutput(...runs);
            return failed ? { ok: false, output, error: errorText(failed) } : { ok: true, output };
        });
    }

    async add(paths: readonly string[]): Promise<GitOperationResult> {
        return this.handle.write(async () => result(await this.handle.run(['--literal-pathspecs', 'add', '--', ...paths])));
    }

    /** Commit ids for refs of the given type (used by tests and the branch popup's lazy reload). */
    async listRefs(): Promise<GitRef[]> {
        const refs = await this.handle.read(['for-each-ref', `--format=${FOR_EACH_REF_FORMAT}`], { log: 'none' });
        return refs.code === 0 ? parseForEachRef(refs.stdout) : [];
    }
}
