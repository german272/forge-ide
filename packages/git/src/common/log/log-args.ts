import type { GitLogFilter } from '../git-advanced-protocol.js';

/** Building the `git log` command line of a Log request (pure). */

/** All local and remote branches, tags and HEAD: WebStorm's «All branches». */
export const ALL_REFS_ARGS = ['--branches', '--remotes', '--tags', 'HEAD'];

const HASH = /^[0-9a-f]{4,64}$/i;

export function isHashQuery(value: string): boolean {
    return HASH.test(value.trim());
}

/** The filter with blanks removed, so equal filters give equal keys. */
export function normalizeFilter(filter: GitLogFilter | undefined): GitLogFilter {
    if (!filter) {
        return {};
    }
    const text = (value: string | undefined): string | undefined => {
        const trimmed = value?.trim();
        return trimmed ? trimmed : undefined;
    };
    const list = (values: readonly string[] | undefined): readonly string[] | undefined => {
        const cleaned = (values ?? []).map(value => value.trim()).filter(Boolean);
        return cleaned.length > 0 ? cleaned : undefined;
    };
    const time = (value: number | undefined): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
    const normalized: { -readonly [K in keyof GitLogFilter]: GitLogFilter[K] } = {};
    const refs = list(filter.refs);
    const paths = list(filter.paths);
    const author = text(filter.author);
    const textQuery = text(filter.text);
    const hash = text(filter.hash);
    const since = time(filter.since);
    const until = time(filter.until);
    if (refs) {
        normalized.refs = refs;
    }
    if (author) {
        normalized.author = author;
    }
    if (since !== undefined) {
        normalized.since = since;
    }
    if (until !== undefined) {
        normalized.until = until;
    }
    if (paths) {
        normalized.paths = paths.map(p => p.replace(/^\.?\/+/, '').replace(/\/+$/, '') || '.');
    }
    if (textQuery) {
        normalized.text = textQuery;
    }
    if (hash) {
        normalized.hash = hash;
    }
    return normalized;
}

export function filterKey(filter: GitLogFilter): string {
    return JSON.stringify(filter);
}

/**
 * The graph has edges only when every ancestor of a listed commit is listed too (or its parents are
 * rewritten to listed ones, like `--parents` does for path limiting). Author, text, date and hash filters
 * drop commits without rewriting parents: those views are flat.
 */
export function hasGraph(filter: GitLogFilter): boolean {
    return filter.author === undefined && filter.text === undefined && filter.since === undefined
        && filter.until === undefined && filter.hash === undefined;
}

function isoDate(ms: number): string {
    return new Date(ms).toISOString();
}

export interface LogArgsOptions {
    readonly format: string;
    readonly skip?: number;
    /** -n; undefined = no limit. */
    readonly count?: number;
}

/**
 * `git log -z --topo-order` with the filter. A hash filter is answered by `hashLogArgs`. Revisions come
 * after `--end-of-options` (a ref named like an option cannot inject one), paths after `--`.
 */
export function logArgs(filter: GitLogFilter, options: LogArgsOptions): string[] {
    const args = ['log', '-z', `--format=${options.format}`, '--topo-order', '--no-color'];
    if (filter.paths) {
        // Parent rewriting: the graph connects the commits that touch the paths.
        args.push('--parents');
    }
    if (filter.author !== undefined || filter.text !== undefined) {
        // Fixed strings for both: an author like "a.b+c" is not a regular expression.
        args.push('--fixed-strings', '--regexp-ignore-case');
    }
    if (filter.author !== undefined) {
        args.push(`--author=${filter.author}`);
    }
    if (filter.text !== undefined) {
        args.push(`--grep=${filter.text}`);
    }
    if (filter.since !== undefined) {
        args.push(`--since=${isoDate(filter.since)}`);
    }
    if (filter.until !== undefined) {
        args.push(`--until=${isoDate(filter.until)}`);
    }
    if (options.skip) {
        args.push(`--skip=${options.skip}`);
    }
    if (options.count !== undefined) {
        args.push(`--max-count=${options.count}`);
    }
    if (filter.refs) {
        args.push('--end-of-options', ...filter.refs);
    } else {
        args.push(...ALL_REFS_ARGS);
    }
    args.push('--');
    if (filter.paths) {
        args.push(...filter.paths);
    }
    return args;
}

/** One commit by hash (prefix): `git log -1 --no-walk <hash>`. undefined when the value is not a hash. */
export function hashLogArgs(hash: string, format: string): string[] | undefined {
    if (!isHashQuery(hash)) {
        return undefined;
    }
    return ['log', '-z', `--format=${format}`, '--no-walk', '--max-count=1', '--no-color', `${hash.trim()}^{commit}`, '--'];
}
