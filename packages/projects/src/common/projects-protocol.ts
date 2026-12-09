import type { RpcServer } from '@theia/core/lib/common/messaging/proxy-factory';

/**
 * RPC between the Electron main process (ProjectManager, one per app) and each project's frontend
 * (one Theia frontend per project, each in its own WebContentsView of the single window).
 * Main side: `ElectronConnectionHandler` + `RpcConnectionHandler(FORGE_PROJECTS_PATH, ...)`.
 * Frontend side: `ElectronIpcConnectionProvider.createProxy(container, FORGE_PROJECTS_PATH, client)`.
 * See docs/stage4-design.md.
 */
export const FORGE_PROJECTS_PATH = '/services/forge-projects';

/** URL query parameter carrying the project id of a view: `index.html?port=…&forgeProject=<id>#<root>`. */
export const PROJECT_ID_QUERY = 'forgeProject';

/** State of an open project tab. A closed project is not a tab: it lives in `recent`. */
export type ProjectState = 'active' | 'warm' | 'hibernated';

export interface ProjectInfo {
    /** uuid, stable across restarts. */
    readonly id: string;
    /** Default: the folder name. */
    readonly name: string;
    /** Absolute fs path of the folder (or `.theia-workspace` file). Empty while a bootstrap view has no workspace. */
    readonly root: string;
    /** Theme colour token of the tab dot, e.g. `--forge-project-3` (packages/theme). */
    readonly color: string;
    readonly state: ProjectState;
    /** Epoch ms of the last activation. */
    readonly lastActiveAt: number;
    /** A command failed in a terminal while the project was in the background (red dot). Cleared on activation. */
    readonly failed: boolean;
    /** A command runs in one of the project's terminals: never hibernated automatically. */
    readonly busy: boolean;
    /** Uncommitted changes (blue dot), stage 5. */
    readonly dirtyGit: boolean;
}

export interface RecentProject {
    readonly id: string;
    readonly name: string;
    readonly root: string;
    readonly color: string;
    /** Epoch ms the project was last active. */
    readonly lastActiveAt: number;
}

export interface ProjectsSnapshot {
    /** Open tabs in tab order. */
    readonly projects: readonly ProjectInfo[];
    readonly activeId: string | undefined;
    /** Closed projects, most recent first (at most MAX_RECENT_PROJECTS). */
    readonly recent: readonly RecentProject[];
}

export const MAX_RECENT_PROJECTS = 30;

/** Why a view became the active one. `startedAt`: epoch ms of the user action (in the previous view). */
export interface ActivationInfo {
    readonly kind: 'switch' | 'wake' | 'start';
    readonly startedAt: number;
}

export interface HelloResult {
    readonly snapshot: ProjectsSnapshot;
    /** The project's stored UI state (`~/.forge/projects/<id>/state.json`): StorageService entries. */
    readonly state: Readonly<Record<string, unknown>>;
    /** Set when this view was created to wake the project (or at startup): the frontend records ForgeMeasure.ProjectWake. */
    readonly activation?: ActivationInfo;
    /** Pending file to open once the frontend is ready (openInProject on a hibernated project). */
    readonly pendingOpen?: OpenUriRequest;
}

export interface ProjectFlagsUpdate {
    readonly busy?: boolean;
    /** Unsaved editors: never hibernated automatically (Theia cannot keep unsaved text across a reload). */
    readonly dirtyEditors?: boolean;
    readonly dirtyGit?: boolean;
}

/** From preferences `forge.projects.warmLimit` / `forge.projects.hibernateAfterMinutes`; sent by the active frontend. */
export interface ProjectsSettings {
    readonly warmLimit: number;
    readonly hibernateAfterMs: number;
}

/**
 * Open tabs stay warm: no sleep by timer (hibernateAfterMs 0 = never), and up to 5 background projects
 * keep their views; only beyond that the least recently used one sleeps.
 */
export const DEFAULT_PROJECTS_SETTINGS: ProjectsSettings = { warmLimit: 5, hibernateAfterMs: 0 };

export interface OpenProjectOptions {
    /** Default true. */
    readonly activate?: boolean;
    /** Epoch ms of the user action, for the switch/wake measure. */
    readonly startedAt?: number;
}

export interface OpenUriRequest {
    /** `file://` URI string. */
    readonly uri: string;
    /** 0-based position to reveal. */
    readonly selection?: { readonly line: number; readonly character: number };
}

export const ProjectsServer = Symbol('ProjectsServer');
export interface ProjectsServer extends RpcServer<ProjectsClient> {
    /**
     * First call of every view: binds this connection to the project (id from the URL query) and returns
     * the snapshot and the stored state. `root` is the frontend's workspace root ('' if none): binds a
     * bootstrap project whose root was unknown when its view was created.
     */
    hello(projectId: string, root: string): Promise<HelloResult>;
    getSnapshot(): Promise<ProjectsSnapshot>;
    /**
     * Opens a folder as a project tab, or switches to the tab that already has it (realpath compare).
     * Resolves to the project id, undefined when the path is not an existing folder / workspace file.
     */
    open(path: string, options?: OpenProjectOptions): Promise<string | undefined>;
    activate(projectId: string, startedAt: number): Promise<void>;
    /** Ctrl+Tab (1) / Ctrl+Shift+Tab (-1), recent order. */
    cycle(direction: 1 | -1, startedAt: number): Promise<void>;
    /** Ctrl+Alt+N: 1-based tab number; no-op beyond the last tab. */
    switchTo(index: number, startedAt: number): Promise<void>;
    /**
     * Closes a tab. Asks the project's view about unsaved editors (Theia dialog); kills the project's
     * terminals. Resolves false when the user cancelled. The UI confirms running processes before calling.
     */
    close(projectId: string): Promise<boolean>;
    /** Puts a non-active project to sleep now (tests, debugging). */
    hibernate(projectId: string): Promise<void>;
    /** Drag-and-drop in the title bar: moves the tab to `toIndex` (0-based, in the current order). */
    move(projectId: string, toIndex: number): Promise<void>;
    setFlags(projectId: string, flags: ProjectFlagsUpdate): Promise<void>;
    /** A terminal command failed in the project with this root (reported by the active view for other projects). */
    reportCommandFailed(projectRoot: string): Promise<void>;
    configure(settings: ProjectsSettings): Promise<void>;
    /** Activates (wakes) the project and asks its view to open the file. */
    openInProject(projectId: string, request: OpenUriRequest, startedAt: number): Promise<void>;
    removeRecent(root: string): Promise<void>;
    /** Writes StorageService entries of the project (`null` deletes a key). Main writes state.json with a 1 s debounce. */
    setStateEntries(projectId: string, entries: Readonly<Record<string, unknown>>): Promise<void>;
}

export const ProjectsClient = Symbol('ProjectsClient');
export interface ProjectsClient {
    onDidChangeProjects(snapshot: ProjectsSnapshot): void;
    /** This (warm) view was just shown. */
    onDidActivate(info: ActivationInfo): void;
    /** Before hibernation or window close: store the shell layout, terminals and pending state entries now. */
    flushState(): Promise<void>;
    /** Open a file in this project (after openInProject). */
    openUri(request: OpenUriRequest): void;
}
