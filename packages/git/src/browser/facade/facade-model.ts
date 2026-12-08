import type { GitChange, GitCommitFile, GitPushRequest, GitRemote, GitRepository, GitStatus } from '../../common/git-protocol.js';
import type { FacadeRepositoryDto, FacadeWriteRequest } from '../../common/facade/facade-protocol.js';

/** Pure logic of the facade's frontend side (no Theia imports): DTOs and the mapping of API writes. */

export function toRepositoryDto(repository: GitRepository, status: GitStatus | undefined, remotes: readonly GitRemote[], refsVersion: number): FacadeRepositoryDto {
    const dto: FacadeRepositoryDto = {
        root: repository.root,
        kind: repository.kind,
        branch: status?.branch,
        changes: status?.changes ?? [],
        remotes,
        refsVersion,
        generation: status?.generation ?? 0
    };
    return status?.operation ? { ...dto, operation: status.operation } : dto;
}

/**
 * The files `Repository.commit` commits. VS Code commits the index (or every tracked change with `all`); our
 * commit takes a file list (whole files, their working tree content), so: the staged files, or all tracked
 * changes. Unresolved conflicts are never included (git would refuse the commit).
 */
export function commitFiles(changes: readonly GitChange[], all: boolean | 'tracked' | undefined): GitCommitFile[] {
    const selected = changes.filter(change => change.kind !== 'conflict' && (all ? change.kind !== 'untracked' : change.staged));
    return selected.map(change => change.origPath !== undefined ? { path: change.path, origPath: change.origPath } : { path: change.path });
}

/** `clean` → rollback: untracked files are deleted, tracked ones restored. */
export function splitCleanPaths(paths: readonly string[], changes: readonly GitChange[]): { untracked: string[]; tracked: string[] } {
    const untrackedSet = new Set(changes.filter(change => change.kind === 'untracked').map(change => change.path));
    const untracked: string[] = [];
    const tracked: string[] = [];
    for (const path of paths) {
        (untrackedSet.has(path) ? untracked : tracked).push(path);
    }
    return { untracked, tracked };
}

type PushWrite = Extract<FacadeWriteRequest, { op: 'push' }>;

/**
 * `Repository.push(remote?, branch?, setUpstream?, force?)` → our push request. Defaults as in VS Code: the current
 * branch to its upstream; without an upstream to 'origin' (or the only remote) under the same name, setting the
 * upstream. `branch` may be a refspec "local:remote". Any force mode becomes --force-with-lease.
 */
export function pushRequest(request: PushWrite, status: GitStatus | undefined, remotes: readonly GitRemote[]): GitPushRequest | string {
    const head = status?.branch.head;
    const detached = status?.branch.detached ?? false;
    let branch = request.branch;
    let remoteBranch: string | undefined;
    if (branch !== undefined && branch.includes(':')) {
        [branch, remoteBranch] = branch.split(':', 2) as [string, string];
    }
    branch = branch || (detached ? undefined : head);
    if (!branch) {
        return 'HEAD is detached: nothing to push';
    }
    const upstream = branch === head ? status?.branch.upstream : undefined;
    const remoteNames = remotes.map(remote => remote.name);
    const upstreamRemote = upstream !== undefined
        ? [...remoteNames].sort((a, b) => b.length - a.length).find(name => upstream.startsWith(`${name}/`))
        : undefined;
    const upstreamBranch = upstreamRemote !== undefined && upstream !== undefined ? upstream.substring(upstreamRemote.length + 1) : undefined;
    const remote = request.remote ?? upstreamRemote ?? (remoteNames.includes('origin') ? 'origin' : remoteNames[0]);
    if (!remote) {
        return 'No remote to push to';
    }
    if (remoteBranch === undefined) {
        remoteBranch = remote === upstreamRemote && upstreamBranch !== undefined ? upstreamBranch : branch;
    }
    return {
        repo: request.repo,
        branch,
        remote,
        remoteBranch,
        force: request.force ? 'with-lease' : 'none',
        setUpstream: request.setUpstream ?? upstream === undefined
    };
}

const WRITE_OPS: ReadonlySet<string> = new Set<FacadeWriteRequest['op']>([
    'commit', 'checkout', 'createBranch', 'deleteBranch', 'fetch', 'pull', 'push', 'add', 'clean', 'merge', 'mergeAbort',
    'rebase', 'tag', 'stash', 'unstash', 'dropStash', 'status'
]);

/** Shape check of a request coming from the plugin host (the extension is ours, so a light check). */
export function isWriteRequest(value: unknown): value is FacadeWriteRequest {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record.op === 'string' && WRITE_OPS.has(record.op) && typeof record.repo === 'string';
}
