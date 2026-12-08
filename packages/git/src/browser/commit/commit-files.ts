import type { GitChangelistsData, GitStatus } from '../../common/git-protocol.js';
import { isEqualOrInside, joinPath, relativeTo } from '../core/git-paths.js';
import { assignmentIndex } from './changelist-ops.js';
import { CommitTreeFile, UNVERSIONED_LIST_ID } from './commit-tree.js';

export interface CommitRepositoryInput {
    readonly root: string;
    readonly name: string;
    readonly status: GitStatus | undefined;
}

/**
 * The changed files the Commit tool window shows: every change of the project's repositories (only those
 * inside the project when the project is a sub-folder of a repository), without a parent repository's
 * entries for a nested repository; untracked files go to Unversioned Files, the rest to their changelist.
 */
export function collectCommitFiles(
    projectRoot: string | undefined, repositories: readonly CommitRepositoryInput[], data: GitChangelistsData
): CommitTreeFile[] {
    const index = assignmentIndex(data);
    const files: CommitTreeFile[] = [];
    for (const repo of repositories) {
        if (!repo.status) {
            continue;
        }
        const nested = repositories
            .filter(other => other.root !== repo.root && isEqualOrInside(other.root, repo.root))
            .map(other => relativeTo(repo.root, other.root) ?? '')
            .filter(path => path !== '');
        const prefix = projectRoot ? relativeTo(repo.root, projectRoot) : undefined;
        for (const change of repo.status.changes) {
            // A folder entry (an untracked nested repository nobody detected) is not a file to commit.
            if (change.path.endsWith('/') || (prefix && !change.path.startsWith(`${prefix}/`))) {
                continue;
            }
            if (nested.some(root => change.path === root || change.path.startsWith(`${root}/`))) {
                continue;
            }
            const path = joinPath(repo.root, change.path);
            const untracked = change.kind === 'untracked';
            files.push({
                path,
                repo: repo.root,
                repoName: repo.name,
                relPath: change.path,
                ...(change.origPath ? { origPath: change.origPath } : {}),
                kind: change.kind,
                xy: change.xy,
                listId: untracked ? UNVERSIONED_LIST_ID : index.get(path) ?? data.activeId
            });
        }
    }
    return files;
}
