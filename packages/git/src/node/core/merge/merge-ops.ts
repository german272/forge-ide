import * as fs from 'fs';
import * as path from 'path';
import type { GitOperation, GitOperationResult } from '../../../common/git-protocol.js';
import type { GitConflictFile, GitConflicts, GitMergeModel } from '../../../common/git-advanced-protocol.js';
import { commitLabel, isSubmoduleConflict, mergeSourceName, parseUnmerged, sideState, UnmergedEntry } from '../../../common/merge/conflicts-parser.js';
import { detectEol, diff3Texts } from '../../../common/merge/diff3.js';
import type { GitContent } from '../content.js';
import { looksBinary, resolveInRepo } from '../content.js';
import { combinedOutput, errorText, GitRunResult } from '../git-runner.js';
import { detectOperation, GitRepositoryHandle } from '../repository.js';

/** Blobs bigger than this are not read for the binary check of the conflicts list (treated as text). */
const BINARY_CHECK_MAX_BYTES = 8 * 1024 * 1024;

function combine(runs: readonly GitRunResult[], skipped: readonly string[] = []): GitOperationResult {
    const output = runs.map(run => combinedOutput(run)).filter(Boolean).join('\n');
    const failed = runs.find(run => run.code !== 0);
    if (failed) {
        return { ok: false, output, error: errorText(failed) };
    }
    if (runs.length === 0) {
        return { ok: false, output, error: skipped.length > 0 ? `Not in conflict: ${skipped.join(', ')}` : 'Nothing to resolve' };
    }
    return { ok: true, output };
}

/** Splits `git cat-file --batch` output into the objects' contents (undefined for missing objects). */
export function parseCatFileBatch(output: Buffer): (Buffer | undefined)[] {
    const objects: (Buffer | undefined)[] = [];
    let offset = 0;
    while (offset < output.length) {
        const newline = output.indexOf(10, offset);
        if (newline < 0) {
            break;
        }
        const header = output.toString('utf8', offset, newline).split(' ');
        offset = newline + 1;
        if (header[1] === 'missing' || header.length < 3) {
            objects.push(undefined);
            continue;
        }
        const size = Number(header[2]);
        objects.push(output.subarray(offset, offset + size));
        offset += size + 1;
    }
    return objects;
}

/** Conflicted files, the three-way merge model, Accept Yours / Theirs, resolve (stage 6, owner: Merge). */
export class GitMergeOps {

    constructor(protected readonly handle: GitRepositoryHandle, protected readonly content: GitContent) { }

    protected get root(): string {
        return this.handle.root;
    }

    protected get gitDir(): string {
        return this.handle.repo.gitDir;
    }

    async getConflicts(): Promise<GitConflicts> {
        const [entries, operation] = await Promise.all([this.unmerged(), detectOperation(this.gitDir)]);
        const [labels, binary] = await Promise.all([this.labels(operation), this.binaryPaths(entries)]);
        const files: GitConflictFile[] = entries.map(entry => ({
            path: entry.path,
            ours: sideState(entry, 'ours'),
            theirs: sideState(entry, 'theirs'),
            binary: binary.has(entry.path)
        }));
        return { repo: this.root, ...(operation ? { operation } : {}), oursLabel: labels.ours, theirsLabel: labels.theirs, files };
    }

    async getMergeModel(relative: string): Promise<GitMergeModel> {
        const [entry] = await this.unmerged([relative]);
        if (!entry || entry.path !== relative) {
            throw new Error(`${relative} is not in conflict`);
        }
        const [labels, base, ours, theirs] = await Promise.all([
            detectOperation(this.gitDir).then(operation => this.labels(operation)),
            this.blob(entry, 1), this.blob(entry, 2), this.blob(entry, 3)
        ]);
        const binary = isSubmoduleConflict(entry) || [base, ours, theirs].some(buffer => buffer !== undefined && looksBinary(buffer));
        const model = {
            repo: this.root,
            path: relative,
            oursLabel: labels.ours,
            theirsLabel: labels.theirs,
            binary
        };
        if (binary) {
            return { ...model, chunks: [], eol: '\n' };
        }
        const [baseText, oursText, theirsText] = [base, ours, theirs].map(buffer => buffer?.toString('utf8'));
        return {
            ...model,
            ...(baseText !== undefined ? { base: baseText } : {}),
            ...(oursText !== undefined ? { ours: oursText } : {}),
            ...(theirsText !== undefined ? { theirs: theirsText } : {}),
            chunks: diff3Texts(baseText, oursText, theirsText),
            eol: detectEol(oursText, theirsText, baseText)
        };
    }

    async acceptConflictSide(paths: readonly string[], side: 'ours' | 'theirs'): Promise<GitOperationResult> {
        return this.handle.write(async () => {
            const entries = new Map((await this.unmerged(paths, false)).map(entry => [entry.path, entry]));
            const keep: string[] = [];
            const remove: string[] = [];
            const skipped: string[] = [];
            for (const p of paths) {
                const entry = entries.get(p);
                if (!entry) {
                    skipped.push(p);
                } else if (sideState(entry, side) === 'deleted') {
                    remove.push(p);
                } else {
                    keep.push(p);
                }
            }
            const runs: GitRunResult[] = [];
            if (keep.length > 0) {
                const checkout = await this.handle.run(['--literal-pathspecs', 'checkout', `--${side}`, '--', ...keep]);
                runs.push(checkout);
                if (checkout.code === 0) {
                    runs.push(await this.handle.run(['--literal-pathspecs', 'add', '--', ...keep]));
                }
            }
            if (remove.length > 0 && runs.every(run => run.code === 0)) {
                runs.push(await this.handle.run(['--literal-pathspecs', 'rm', '-q', '-f', '--ignore-unmatch', '--', ...remove]));
            }
            return combine(runs, skipped);
        }, { blocksStatus: true });
    }

    async resolveConflict(relative: string, text: string | undefined): Promise<GitOperationResult> {
        const absolute = resolveInRepo(this.root, relative);
        return this.handle.write(async () => {
            if (text !== undefined) {
                await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
                await fs.promises.writeFile(absolute, text, 'utf8');
            }
            const exists = await fs.promises.lstat(absolute).then(() => true, () => false);
            const run = await this.handle.run(exists
                ? ['--literal-pathspecs', 'add', '--', relative]
                : ['--literal-pathspecs', 'rm', '-q', '--cached', '--ignore-unmatch', '--', relative]);
            return combine([run]);
        }, { blocksStatus: true });
    }

    /** Unmerged index entries (all, or of these paths). `queued` = a queued read, else run now (inside a write). */
    protected async unmerged(paths?: readonly string[], queued = true): Promise<UnmergedEntry[]> {
        const args = paths && paths.length > 0
            ? ['--literal-pathspecs', 'ls-files', '-u', '-z', '--', ...paths]
            : ['ls-files', '-u', '-z'];
        const run = queued
            ? await this.handle.read(args, { log: 'none' })
            : await this.handle.run(args, { log: 'none', readOnly: true });
        return run.code === 0 ? parseUnmerged(run.stdout) : [];
    }

    protected async blob(entry: UnmergedEntry, stage: 1 | 2 | 3): Promise<Buffer | undefined> {
        const info = entry.stages[stage];
        if (!info || info.mode === '160000') {
            return undefined;
        }
        const run = await this.handle.read(['cat-file', 'blob', info.oid], { log: 'none' });
        return run.code === 0 ? run.stdoutBuffer : undefined;
    }

    /** Paths whose ours / theirs blobs look binary (one `cat-file --batch` for all of them). */
    protected async binaryPaths(entries: readonly UnmergedEntry[]): Promise<Set<string>> {
        const binary = new Set<string>();
        const oids: { path: string; oid: string }[] = [];
        for (const entry of entries) {
            if (isSubmoduleConflict(entry)) {
                binary.add(entry.path);
                continue;
            }
            for (const stage of [2, 3]) {
                const info = entry.stages[stage];
                if (info) {
                    oids.push({ path: entry.path, oid: info.oid });
                }
            }
        }
        if (oids.length === 0) {
            return binary;
        }
        // Sizes first: huge blobs are not read just to look for a NUL byte.
        const check = await this.handle.read(['cat-file', '--batch-check'], { log: 'none', input: oids.map(o => o.oid).join('\n') + '\n' });
        const sizes = check.code === 0 ? check.stdout.split('\n').map(line => Number(line.split(' ')[2])) : [];
        const readable = oids.filter((_, index) => (sizes[index] ?? 0) <= BINARY_CHECK_MAX_BYTES);
        if (readable.length === 0) {
            return binary;
        }
        const batch = await this.handle.read(['cat-file', '--batch'], { log: 'none', input: readable.map(o => o.oid).join('\n') + '\n' });
        if (batch.code !== 0) {
            return binary;
        }
        parseCatFileBatch(batch.stdoutBuffer).forEach((buffer, index) => {
            if (buffer && looksBinary(buffer)) {
                binary.add(readable[index].path);
            }
        });
        return binary;
    }

    protected async readGitFile(name: string): Promise<string | undefined> {
        try {
            return (await fs.promises.readFile(path.join(this.gitDir, ...name.split('/')), 'utf8')).trim();
        } catch {
            return undefined;
        }
    }

    protected async currentBranch(): Promise<string | undefined> {
        const run = await this.handle.read(['symbolic-ref', '--short', '-q', 'HEAD'], { log: 'none' });
        const name = run.code === 0 ? run.stdout.trim() : '';
        return name || undefined;
    }

    /** "abc1234 Subject" of a revision; undefined when it does not resolve. */
    protected async describeCommit(rev: string | undefined): Promise<string | undefined> {
        if (!rev) {
            return undefined;
        }
        const run = await this.handle.read(['log', '-1', '--format=%h%x00%s', rev, '--'], { log: 'none' });
        if (run.code !== 0 || !run.stdout.includes('\0')) {
            return undefined;
        }
        const [short, subject] = run.stdout.trim().split('\0');
        return commitLabel(short, subject);
    }

    protected async shortOid(rev: string | undefined): Promise<string | undefined> {
        if (!rev) {
            return undefined;
        }
        const run = await this.handle.read(['rev-parse', '--short', '--verify', '-q', `${rev}^{commit}`], { log: 'none' });
        return run.code === 0 ? run.stdout.trim() || undefined : undefined;
    }

    /** A branch (local first, then remote) pointing at a commit, else its short id. */
    protected async nameOfCommit(oid: string | undefined): Promise<string | undefined> {
        if (!oid) {
            return undefined;
        }
        const run = await this.handle.read(['for-each-ref', '--points-at', oid, '--format=%(refname)', 'refs/heads', 'refs/remotes'], { log: 'none' });
        const refs = run.code === 0 ? run.stdout.split('\n').map(line => line.trim()).filter(line => line && !line.endsWith('/HEAD')) : [];
        const local = refs.find(ref => ref.startsWith('refs/heads/'));
        if (local) {
            return local.substring('refs/heads/'.length);
        }
        if (refs.length > 0) {
            return refs[0].substring('refs/remotes/'.length);
        }
        return this.shortOid(oid);
    }

    /**
     * Column labels. Merge: ours = the current branch, theirs = the merged branch. Rebase: ours = the
     * upstream being rebased onto (HEAD), theirs = the commit being applied (WebStorm shows that swap).
     * Cherry-pick / revert: theirs = the picked commit.
     */
    protected async labels(operation: GitOperation | undefined): Promise<{ ours: string; theirs: string }> {
        if (operation === 'rebase') {
            const dir = await this.readGitFile('rebase-merge/onto') !== undefined ? 'rebase-merge' : 'rebase-apply';
            const [onto, headName, rebaseHead, stopped] = await Promise.all([
                this.readGitFile(`${dir}/onto`), this.readGitFile(`${dir}/head-name`),
                this.readGitFile('REBASE_HEAD'), this.readGitFile(`${dir}/stopped-sha`)
            ]);
            const [ontoName, applying] = await Promise.all([this.nameOfCommit(onto), this.describeCommit(rebaseHead ?? stopped)]);
            const branch = headName && headName !== 'detached HEAD' ? headName.replace(/^refs\/heads\//, '') : undefined;
            const theirs = applying ? (branch ? `${branch}: ${applying}` : applying) : branch;
            return { ours: ontoName ?? 'Yours', theirs: theirs ?? 'Theirs' };
        }
        const ours = await this.currentBranch() ?? await this.shortOid('HEAD') ?? 'Yours';
        if (operation === 'merge') {
            const [message, mergeHead] = await Promise.all([this.readGitFile('MERGE_MSG'), this.readGitFile('MERGE_HEAD')]);
            const source = message ? mergeSourceName(message) : undefined;
            const firstHead = mergeHead?.split('\n')[0];
            return { ours, theirs: source ?? await this.shortOid(firstHead) ?? 'Theirs' };
        }
        if (operation === 'cherry-pick') {
            return { ours, theirs: await this.describeCommit(await this.readGitFile('CHERRY_PICK_HEAD')) ?? 'Theirs' };
        }
        if (operation === 'revert') {
            const reverted = await this.describeCommit(await this.readGitFile('REVERT_HEAD'));
            return { ours, theirs: reverted ? `Revert of ${reverted}` : 'Theirs' };
        }
        return { ours, theirs: 'Theirs' };
    }
}
