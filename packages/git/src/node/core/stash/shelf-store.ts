import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { GitChangeKind, GitOperationResult } from '../../../common/git-protocol.js';
import type { GitShelf, GitShelvedFileContent, GitShelveRequest, GitStoppedResult, GitUnshelveRequest } from '../../../common/git-advanced-protocol.js';
import { parseNulList } from '../../../common/refs-parser.js';
import { PatchFile, applyFilePatch, joinPatch, splitPatch } from '../../../common/stash/patch-split.js';
import { forgeHomeDir, safeProjectSegment } from '../changelist-store.js';
import { EMPTY_TREE_OID, type GitContent, looksBinary, resolveInRepo } from '../content.js';
import { GitRunResult, combinedOutput, errorText } from '../git-runner.js';
import type { GitRepositoryHandle } from '../repository.js';

/** What the shelf needs of an open repository (GitService resolves GitShelf.repo / request.repo to it). */
export interface ShelfRepository {
    readonly handle: GitRepositoryHandle;
    readonly content: GitContent;
}

export const SHELF_META_FILE = 'shelf.json';
export const SHELF_PATCH_FILE = 'changes.patch';

/** shelf.json (GitShelf without projectId, which is the folder it lives in). */
interface ShelfMeta {
    readonly version: 1;
    readonly id: string;
    readonly name: string;
    readonly date: number;
    readonly repo: string;
    readonly files: GitShelf['files'];
}

const SHELF_ID = /^[A-Za-z0-9_-]{1,80}$/;
const KINDS: readonly GitChangeKind[] = ['modified', 'added', 'deleted', 'renamed', 'copied', 'typechange', 'untracked', 'conflict'];

/** Options that make `git diff` output independent of the user's diff config, for a patch `git apply` takes back. */
const PATCH_DIFF_ARGS = ['diff', '--cached', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv',
    '--src-prefix=a/', '--dst-prefix=b/', '--no-relative', '--ignore-submodules=none'];

/** Patch text as one char per byte (lossless for any file encoding); paths inside are UTF-8 bytes. */
function latin1ToUtf8(raw: string): string {
    return Buffer.from(raw, 'latin1').toString('utf8');
}

function validateMeta(value: unknown, id: string): ShelfMeta | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.date !== 'number' || typeof record.repo !== 'string' || !Array.isArray(record.files)) {
        return undefined;
    }
    const files: { path: string; kind: GitChangeKind; origPath?: string }[] = [];
    for (const file of record.files as unknown[]) {
        if (typeof file !== 'object' || file === null) {
            return undefined;
        }
        const entry = file as Record<string, unknown>;
        if (typeof entry.path !== 'string' || !KINDS.includes(entry.kind as GitChangeKind)) {
            return undefined;
        }
        files.push({ path: entry.path, kind: entry.kind as GitChangeKind, ...(typeof entry.origPath === 'string' ? { origPath: entry.origPath } : {}) });
    }
    return { version: 1, id, name: record.name, date: record.date, repo: record.repo, files };
}

let tmpCounter = 0;

async function writeAtomic(file: string, content: string | Buffer): Promise<void> {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
    await fs.promises.writeFile(tmp, content);
    await fs.promises.rename(tmp, file);
}

function kindOf(file: PatchFile): GitChangeKind {
    return file.status;
}

function fail(error: string, output = ''): GitOperationResult & GitStoppedResult {
    return { ok: false, output, error };
}

/**
 * Shelf: our own patches, stored per project in `<forgeHome>/projects/<projectId>/shelf/<id>/` (forgeHome:
 * FORGE_HOME or ~/.forge, like changelists): `shelf.json` (name, date, repository, files) and `changes.patch`
 * (`git diff --binary --full-index HEAD` of the shelved files, untracked ones as new files). Unshelve applies
 * the patch (all or selected files) with `git apply`, falling back to `--3way`. Stage 6, owner: Stash/Shelf.
 */
export class GitShelfStore {

    protected readonly baseDir: string;
    /** One mutation of a shelf folder at a time (unshelve + remove applied vs rename / delete). */
    protected lock: Promise<unknown> = Promise.resolve();

    constructor(forgeHome?: string) {
        this.baseDir = forgeHome ?? forgeHomeDir();
    }

    protected projectDir(projectId: string): string {
        return path.join(this.baseDir, 'projects', safeProjectSegment(projectId), 'shelf');
    }

    protected shelfDir(projectId: string, shelfId: string): string {
        if (!SHELF_ID.test(shelfId)) {
            throw new Error(`Invalid shelf id: ${shelfId}`);
        }
        return path.join(this.projectDir(projectId), shelfId);
    }

    protected exclusive<T>(task: () => Promise<T>): Promise<T> {
        const run = this.lock.then(task, task);
        this.lock = run.catch(() => undefined);
        return run;
    }

    protected newId(): string {
        return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    }

    protected async readMeta(projectId: string, shelfId: string): Promise<ShelfMeta | undefined> {
        try {
            const text = await fs.promises.readFile(path.join(this.shelfDir(projectId, shelfId), SHELF_META_FILE), 'utf8');
            return validateMeta(JSON.parse(text), shelfId);
        } catch {
            return undefined;
        }
    }

    protected async requireMeta(projectId: string, shelfId: string): Promise<ShelfMeta> {
        const meta = await this.readMeta(projectId, shelfId);
        if (!meta) {
            throw new Error(`No such shelved change list: ${shelfId}`);
        }
        return meta;
    }

    protected async readPatch(projectId: string, shelfId: string): Promise<PatchFile[]> {
        const buffer = await fs.promises.readFile(path.join(this.shelfDir(projectId, shelfId), SHELF_PATCH_FILE));
        return splitPatch(buffer.toString('latin1'), latin1ToUtf8);
    }

    protected async writeShelf(projectId: string, meta: ShelfMeta, patch?: string): Promise<void> {
        const dir = this.shelfDir(projectId, meta.id);
        if (patch !== undefined) {
            await writeAtomic(path.join(dir, SHELF_PATCH_FILE), Buffer.from(patch, 'latin1'));
        }
        await writeAtomic(path.join(dir, SHELF_META_FILE), JSON.stringify(meta, undefined, 1));
    }

    protected toShelf(projectId: string, meta: ShelfMeta): GitShelf {
        return { id: meta.id, projectId, repo: meta.repo, name: meta.name, date: meta.date, files: meta.files };
    }

    async getShelves(projectId: string): Promise<GitShelf[]> {
        let names: string[];
        try {
            names = await fs.promises.readdir(this.projectDir(projectId));
        } catch {
            return [];
        }
        const metas = await Promise.all(names.filter(name => SHELF_ID.test(name)).map(name => this.readMeta(projectId, name)));
        return metas.filter((meta): meta is ShelfMeta => meta !== undefined)
            .sort((a, b) => b.date - a.date || b.id.localeCompare(a.id))
            .map(meta => this.toShelf(projectId, meta));
    }

    async shelve(request: GitShelveRequest, repo: ShelfRepository): Promise<GitOperationResult & { readonly shelf?: GitShelf }> {
        const handle = repo.handle;
        const paths = this.expandRenames(handle, request.paths);
        if (paths.length === 0) {
            return fail('Nothing to shelve');
        }
        const name = request.name.trim() || 'Shelved changes';
        return handle.write(async () => {
            const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'forge-shelf-'));
            try {
                const head = await handle.run(['rev-parse', '--verify', '-q', 'HEAD'], { log: 'none', readOnly: true });
                const hasHead = head.code === 0;
                const diff = await this.diffAgainstHead(handle, paths, hasHead, path.join(tmp, 'index'));
                if ('error' in diff) {
                    return fail(diff.error, diff.output);
                }
                if (diff.patch.length === 0) {
                    return fail('No changes to shelve');
                }
                const files = splitPatch(diff.patch, latin1ToUtf8);
                const meta: ShelfMeta = {
                    version: 1,
                    id: this.newId(),
                    name,
                    date: Date.now(),
                    repo: handle.root,
                    files: files.map(file => ({ path: file.path, kind: kindOf(file) }))
                };
                await this.writeShelf(request.projectId, meta, diff.patch);
                const shelf = this.toShelf(request.projectId, meta);
                if (!request.rollback) {
                    return { ok: true, output: '', shelf };
                }
                const rollback = await this.rollback(handle, files, hasHead);
                return rollback.ok ? { ...rollback, shelf } : { ...rollback, error: `Shelved, but the rollback failed: ${rollback.error}`, shelf };
            } finally {
                await fs.promises.rm(tmp, { recursive: true, force: true });
            }
        }, { blocksStatus: request.rollback, refreshStatus: request.rollback });
    }

    /** The old path of a renamed file is shelved with it (its deletion is part of the change). */
    protected expandRenames(handle: GitRepositoryHandle, paths: readonly string[]): string[] {
        const result = new Set(paths);
        for (const change of handle.status?.changes ?? []) {
            if (change.origPath !== undefined && result.has(change.path)) {
                result.add(change.origPath);
            }
        }
        for (const p of result) {
            resolveInRepo(handle.root, p);
        }
        return [...result];
    }

    /**
     * `git diff --cached --binary HEAD -- paths` against a temporary index holding the working tree state of
     * the paths (`git add -A` into a copy of the real index): one patch with modifications, deletions and
     * untracked files as new files, and every new blob written to the object database.
     */
    protected async diffAgainstHead(handle: GitRepositoryHandle, paths: readonly string[], hasHead: boolean, indexFile: string)
        : Promise<{ patch: string } | { error: string; output: string }> {
        const env = { GIT_INDEX_FILE: indexFile };
        const indexPath = await handle.run(['rev-parse', '--git-path', 'index'], { log: 'none', readOnly: true });
        const realIndex = indexPath.code === 0 ? path.resolve(handle.root, indexPath.stdout.trim()) : undefined;
        let copied = false;
        if (realIndex) {
            try {
                await fs.promises.copyFile(realIndex, indexFile);
                copied = true;
            } catch {
                copied = false;
            }
        }
        if (!copied && hasHead) {
            const readTree = await handle.run(['read-tree', 'HEAD'], { env, log: 'background' });
            if (readTree.code !== 0) {
                return { error: errorText(readTree), output: combinedOutput(readTree) };
            }
        }
        const add = await handle.run(['--literal-pathspecs', 'add', '-A', '--', ...paths], { env, log: 'background' });
        if (add.code !== 0) {
            return { error: errorText(add), output: combinedOutput(add) };
        }
        const diff = await handle.run(['--literal-pathspecs', ...PATCH_DIFF_ARGS, hasHead ? 'HEAD' : EMPTY_TREE_OID, '--', ...paths], { env, log: 'none', readOnly: true });
        if (diff.code !== 0) {
            return { error: errorText(diff), output: combinedOutput(diff) };
        }
        return { patch: diff.stdoutBuffer.toString('latin1') };
    }

    /** Restores the shelved files to HEAD: tracked ones from HEAD (index and working tree), new ones removed. */
    protected async rollback(handle: GitRepositoryHandle, files: readonly PatchFile[], hasHead: boolean): Promise<GitOperationResult> {
        const restore: string[] = [];
        const created: string[] = [];
        for (const file of files) {
            if (file.status === 'added' || !hasHead) {
                created.push(file.path);
            } else {
                restore.push(file.path);
            }
        }
        const runs: GitRunResult[] = [];
        if (created.length > 0) {
            runs.push(await handle.run(['--literal-pathspecs', 'rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...created]));
        }
        if (restore.length > 0) {
            runs.push(await handle.run(['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...restore]));
        }
        for (const p of created) {
            await fs.promises.rm(resolveInRepo(handle.root, p), { force: true });
        }
        const failed = runs.find(r => r.code !== 0);
        const output = combinedOutput(...runs);
        return failed ? { ok: false, output, error: errorText(failed) } : { ok: true, output };
    }

    /** `resolveRepo` maps the shelf's repository root to the open repository (undefined = not open). */
    async unshelve(request: GitUnshelveRequest, resolveRepo: (root: string) => ShelfRepository | undefined): Promise<GitStoppedResult> {
        const meta = await this.requireMeta(request.projectId, request.shelfId);
        const repo = resolveRepo(meta.repo);
        if (!repo) {
            return fail(`The repository of this shelf is not open: ${meta.repo}`);
        }
        const all = await this.readPatch(request.projectId, request.shelfId);
        const wanted = request.paths ? new Set(request.paths) : undefined;
        const selected = wanted ? all.filter(file => wanted.has(file.path) || (file.oldPath !== undefined && wanted.has(file.oldPath))) : all;
        if (selected.length === 0) {
            return fail('Nothing to unshelve');
        }
        const handle = repo.handle;
        const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'forge-unshelve-'));
        try {
            const patchFile = path.join(tmp, 'changes.patch');
            await fs.promises.writeFile(patchFile, Buffer.from(joinPatch(selected), 'latin1'));
            const outcome = await handle.write(() => this.applyPatch(handle, patchFile, selected), { blocksStatus: true });
            if (request.removeApplied && outcome.applied.length > 0) {
                await this.removeFiles(request.projectId, request.shelfId, outcome.applied);
            }
            return outcome.result;
        } finally {
            await fs.promises.rm(tmp, { recursive: true, force: true });
        }
    }

    /**
     * `git apply` (working tree only); when the files do not match any more, `git apply --3way` (merges
     * with the recorded blobs, may leave conflicts; files it applied cleanly are unstaged again).
     */
    protected async applyPatch(handle: GitRepositoryHandle, patchFile: string, selected: readonly PatchFile[])
        : Promise<{ result: GitStoppedResult; applied: PatchFile[] }> {
        const direct = await handle.run(['apply', '--whitespace=nowarn', patchFile]);
        if (direct.code === 0) {
            return { result: { ok: true, output: combinedOutput(direct) }, applied: [...selected] };
        }
        const threeWay = await handle.run(['apply', '--3way', '--whitespace=nowarn', patchFile]);
        const conflictsRun = await handle.run(['diff', '--name-only', '--diff-filter=U', '-z'], { log: 'none', readOnly: true });
        const conflicts = conflictsRun.code === 0 ? new Set(parseNulList(conflictsRun.stdout)) : new Set<string>();
        const touched = (file: PatchFile) => conflicts.has(file.path) || (file.oldPath !== undefined && conflicts.has(file.oldPath));
        const output = combinedOutput(direct, threeWay);
        if (threeWay.code !== 0 && ![...selected].some(touched)) {
            return { result: { ok: false, output, error: errorText(threeWay) }, applied: [] };
        }
        const applied = selected.filter(file => !touched(file));
        // --3way updates the index too; shelved changes come back as local (unstaged) changes, like the direct apply.
        const clean = applied.flatMap(file => file.oldPath !== undefined && file.oldPath !== file.path ? [file.path, file.oldPath] : [file.path]);
        const head = await handle.run(['rev-parse', '--verify', '-q', 'HEAD'], { log: 'none', readOnly: true });
        if (clean.length > 0 && head.code === 0) {
            await handle.run(['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...clean], { log: 'background' });
        }
        if (threeWay.code === 0) {
            return { result: { ok: true, output }, applied };
        }
        const conflicted = selected.filter(touched).map(file => file.path);
        return {
            result: { ok: false, output, error: `Unshelve produced conflicts in ${conflicted.length} file(s)`, conflicts: conflicted, stopped: 'conflicts' },
            applied
        };
    }

    /** Drops files from a shelf (rewrites its patch); an empty shelf is deleted. */
    protected async removeFiles(projectId: string, shelfId: string, removed: readonly PatchFile[]): Promise<void> {
        await this.exclusive(async () => {
            const meta = await this.readMeta(projectId, shelfId);
            if (!meta) {
                return;
            }
            const gone = new Set(removed.map(file => file.path));
            const remaining = (await this.readPatch(projectId, shelfId)).filter(file => !gone.has(file.path));
            if (remaining.length === 0) {
                await fs.promises.rm(this.shelfDir(projectId, shelfId), { recursive: true, force: true });
                return;
            }
            await this.writeShelf(projectId, { ...meta, files: meta.files.filter(file => !gone.has(file.path)) }, joinPatch(remaining));
        });
    }

    async deleteShelf(projectId: string, shelfId: string): Promise<void> {
        const dir = this.shelfDir(projectId, shelfId);
        await this.exclusive(() => fs.promises.rm(dir, { recursive: true, force: true }));
    }

    async renameShelf(projectId: string, shelfId: string, name: string): Promise<void> {
        const trimmed = name.trim();
        if (!trimmed) {
            throw new Error('The name must not be empty');
        }
        await this.exclusive(async () => {
            const meta = await this.requireMeta(projectId, shelfId);
            await this.writeShelf(projectId, { ...meta, name: trimmed });
        });
    }

    async getShelvedFile(projectId: string, shelfId: string, relative: string, resolveRepo: (root: string) => ShelfRepository | undefined): Promise<GitShelvedFileContent> {
        const meta = await this.requireMeta(projectId, shelfId);
        const file = (await this.readPatch(projectId, shelfId)).find(candidate => candidate.path === relative);
        if (!file) {
            throw new Error(`${relative} is not in this shelf`);
        }
        if (file.binary) {
            return { binary: true };
        }
        const repo = resolveRepo(meta.repo);
        const blob = async (oid: string | undefined): Promise<string | undefined> => {
            if (!repo || !oid) {
                return undefined;
            }
            const run = await repo.handle.read(['cat-file', 'blob', oid], { log: 'none' });
            return run.code === 0 ? run.stdout : undefined;
        };
        let before: string | undefined;
        if (file.status !== 'added') {
            before = await blob(file.oldOid) ?? (repo ? await repo.content.showFile(file.oldPath ?? file.path, 'HEAD') : undefined);
        }
        let after: string | undefined;
        if (file.status !== 'deleted') {
            after = await blob(file.newOid);
            if (after === undefined) {
                const utf8 = { text: latin1ToUtf8(file.text), binary: false };
                after = applyFilePatch(before ?? '', utf8);
            }
        }
        const binary = [before, after].some(text => text !== undefined && looksBinary(Buffer.from(text.substring(0, 8000), 'utf8')));
        return binary ? { binary: true } : { before, after, binary: false };
    }

    /** The repository root a shelf belongs to (GitService checks it is open before unshelving). */
    async repoOf(projectId: string, shelfId: string): Promise<string | undefined> {
        return (await this.readMeta(projectId, shelfId))?.repo;
    }
}
