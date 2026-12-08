import type { GitFileStatus, GitStatusEntry } from '@forge/tree/lib/common/git-status';
import type { GitChangeKind, GitStatus } from '../../common/git-protocol.js';
import { isEqualOrInside, relativeTo } from './git-paths.js';

/** Tree colour status of a GitService change kind. */
export function treeStatusOf(kind: GitChangeKind): GitFileStatus {
    switch (kind) {
        case 'added':
            return 'added';
        case 'untracked':
            return 'untracked';
        case 'deleted':
            return 'deleted';
        case 'renamed':
        case 'copied':
            return 'renamed';
        case 'conflict':
            return 'conflict';
        case 'modified':
        case 'typechange':
        default:
            return 'modified';
    }
}

export interface RepositoryStatusInput {
    /** Absolute working tree root. */
    readonly root: string;
    readonly status: GitStatus | undefined;
}

/**
 * Tree entries (paths relative to the project root) of all repositories of a project:
 *  - the project may be a sub-folder of a repository: the prefix is stripped, entries outside are dropped;
 *  - nested repositories / submodules inside the project get their relative root prepended;
 *  - a repository's entries at or below a nested repository's root are dropped (the parent reports a
 *    nested repo as an untracked folder; its own status is authoritative);
 *  - ignored paths (folders end with '/') become folder entries covering everything inside.
 */
export function projectTreeEntries(projectRoot: string, repositories: readonly RepositoryStatusInput[]): GitStatusEntry[] {
    const sorted = [...repositories].sort((a, b) => a.root.length - b.root.length);
    const entries: GitStatusEntry[] = [];
    for (const repo of sorted) {
        const status = repo.status;
        if (!status) {
            continue;
        }
        const nestedRoots = sorted
            .filter(other => other !== repo && other.root !== repo.root && isEqualOrInside(other.root, repo.root))
            .map(other => relativeTo(repo.root, other.root) ?? '')
            .filter(path => path !== '');
        const isShadowed = (repoPath: string): boolean =>
            nestedRoots.some(nested => repoPath === nested || repoPath.startsWith(`${nested}/`));

        // Where the project root sits relative to this repository, or the repository relative to the project.
        const projectInRepo = relativeTo(repo.root, projectRoot);
        const repoInProject = projectInRepo === undefined ? relativeTo(projectRoot, repo.root) : undefined;
        if (projectInRepo === undefined && repoInProject === undefined) {
            continue;
        }
        const toProjectPath = (repoPath: string, isDir: boolean): { path: string; coversProject: boolean } | undefined => {
            if (projectInRepo !== undefined) {
                if (projectInRepo === '') {
                    return { path: repoPath, coversProject: false };
                }
                if (isDir && (projectInRepo === repoPath || projectInRepo.startsWith(`${repoPath}/`))) {
                    // A folder entry containing the whole project (e.g. the project folder is ignored).
                    return { path: '', coversProject: true };
                }
                return repoPath.startsWith(`${projectInRepo}/`)
                    ? { path: repoPath.substring(projectInRepo.length + 1), coversProject: false }
                    : undefined;
            }
            return { path: repoInProject ? `${repoInProject}/${repoPath}` : repoPath, coversProject: false };
        };

        for (const change of status.changes) {
            if (isShadowed(change.path)) {
                continue;
            }
            const mapped = toProjectPath(change.path, false);
            if (mapped) {
                entries.push({ path: mapped.path, status: treeStatusOf(change.kind) });
            }
        }
        for (const ignored of status.ignored) {
            const isDir = ignored.endsWith('/');
            const repoPath = isDir ? ignored.substring(0, ignored.length - 1) : ignored;
            if (!repoPath || isShadowed(repoPath)) {
                continue;
            }
            const mapped = toProjectPath(repoPath, isDir);
            if (mapped) {
                entries.push(isDir || mapped.coversProject
                    ? { path: mapped.path, status: 'ignored', isDir: true }
                    : { path: mapped.path, status: 'ignored' });
            }
        }
    }
    return entries;
}
