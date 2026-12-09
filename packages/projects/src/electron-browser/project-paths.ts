/**
 * Pure helpers of the project frontend (no Theia / DOM imports, unit-tested): path ownership,
 * the view's URL, preference sanitizing and flag de-duplication.
 */
import { DEFAULT_PROJECTS_SETTINGS, PROJECT_ID_QUERY, ProjectFlagsUpdate, ProjectsSettings } from '../common/projects-protocol.js';

function trimTrailingSlashes(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
}

/** True when `path` is `root` or lies under it: `/a/b` owns `/a/b/c` but not `/a/bc`. */
export function isPathInside(path: string, root: string): boolean {
    if (!root || !path) {
        return false;
    }
    const base = trimTrailingSlashes(root);
    const target = trimTrailingSlashes(path);
    if (target === base) {
        return true;
    }
    return target.startsWith(base === '/' ? '/' : base + '/');
}

/** Same folder, ignoring trailing slashes. */
export function samePath(a: string, b: string): boolean {
    return !!a && !!b && trimTrailingSlashes(a) === trimTrailingSlashes(b);
}

export interface RootedProject {
    readonly id: string;
    readonly root: string;
}

/** The project whose root contains `path`; the longest (innermost) root wins for nested projects. */
export function findOwningProject(path: string, projects: readonly RootedProject[]): string | undefined {
    let owner: RootedProject | undefined;
    for (const project of projects) {
        if (isPathInside(path, project.root) && (!owner || trimTrailingSlashes(project.root).length > trimTrailingSlashes(owner.root).length)) {
            owner = project;
        }
    }
    return owner?.id;
}

const EMPTY_WINDOW_HASH = '!empty';

/** Workspace root of the view from its URL hash (`#/Users/me/app`, URI-encoded like Theia does); '' if none. */
export function workspaceRootFromHash(hash: string): string {
    const raw = hash.startsWith('#') ? hash.slice(1) : hash;
    // `#!empty` is Theia's DEFAULT_WINDOW_HASH: a window without a workspace (main's welcome tab).
    if (!raw || raw === EMPTY_WINDOW_HASH) {
        return '';
    }
    try {
        return decodeURI(raw);
    } catch {
        return raw;
    }
}

/** Project id of the view from its URL query (`?forgeProject=<id>`); undefined in a standalone Theia window. */
export function projectIdFromSearch(search: string): string | undefined {
    const id = new URLSearchParams(search).get(PROJECT_ID_QUERY);
    return id ? id : undefined;
}

function integerAtLeast(min: number, value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback;
}

/** Preference values → settings for main (integers, warm limit min 1, hibernation 0 = never, defaults for garbage). */
export function projectsSettings(warmLimit: unknown, hibernateAfterMinutes: unknown): ProjectsSettings {
    return {
        warmLimit: integerAtLeast(1, warmLimit, DEFAULT_PROJECTS_SETTINGS.warmLimit),
        hibernateAfterMs: integerAtLeast(0, hibernateAfterMinutes, DEFAULT_PROJECTS_SETTINGS.hibernateAfterMs / 60_000) * 60_000
    };
}

export type ProjectFlags = { -readonly [K in keyof ProjectFlagsUpdate]-?: boolean };

/** Only the flags that differ from what was already sent; undefined when nothing changed. */
export function changedFlags(sent: Partial<ProjectFlags>, next: ProjectFlagsUpdate): ProjectFlagsUpdate | undefined {
    const changes: Partial<ProjectFlags> = {};
    let changed = false;
    for (const key of Object.keys(next) as (keyof ProjectFlags)[]) {
        const value = next[key];
        if (value !== undefined && sent[key] !== value) {
            changes[key] = value;
            changed = true;
        }
    }
    return changed ? changes : undefined;
}
