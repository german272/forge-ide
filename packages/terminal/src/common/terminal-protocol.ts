import type { RpcServer } from '@theia/core/lib/common/messaging/proxy-factory';
import type { DependencyStatus } from './dependency-check.js';

/**
 * JSON-RPC between the frontend terminal service and the backend ForgeTerminalServer
 * (`/services/forge-terminal`). The backend owns the shell processes (Theia ShellProcess, so a
 * Theia TerminalWidget attaches with `widget.start(processId)`), the warm pool, shell integration
 * (our own OSC 133 scripts) and project script discovery. Shell events are parsed in the backend
 * from the process output, so strip indicators work while no xterm is rendered.
 */
export const FORGE_TERMINAL_SERVICE_PATH = '/services/forge-terminal';

export interface SpawnOptions {
    /** Absolute cwd. */
    readonly cwd: string;
    /** Shell profile id from listProfiles(); undefined = default ($SHELL / pwsh / cmd). */
    readonly profile?: string;
    readonly cols?: number;
    readonly rows?: number;
    /** Extra environment variables. */
    readonly env?: Readonly<Record<string, string>>;
    /** Command typed into the shell once its first prompt is ready (scripts). */
    readonly command?: string;
    /**
     * Absolute root of the project the shell belongs to (stage 4: one backend serves every project).
     * Used by killProject() and carried by `commandFinished` events. The frontend service always passes it.
     */
    readonly projectRoot?: string;
}

export interface AcquiredShell {
    /** Theia terminal process id: pass to TerminalWidget.start(processId). */
    readonly processId: number;
    /** OS pid of the shell. */
    readonly pid: number;
    /** Shell executable. */
    readonly shell: string;
    /** Taken from the warm pool (prompt already printed) or spawned now. */
    readonly fromPool: boolean;
    /** Shell integration scripts are injected (zsh, bash, fish, pwsh): ShellEvents will arrive. */
    readonly shellIntegration: boolean;
}

export interface ShellProfile {
    readonly id: string;
    /** e.g. zsh, bash, fish, pwsh, Git Bash, WSL. */
    readonly label: string;
    readonly path: string;
    readonly args?: readonly string[];
    readonly isDefault: boolean;
}

export type ProjectScriptSource = 'npm' | 'make' | 'vscode-task' | 'composer' | 'cargo' | 'deno' | 'just';

export interface ProjectScript {
    /** Stable id: `${source}:${relativeFile}:${name}`. */
    readonly id: string;
    /** Button label and terminal name, e.g. `dev`. */
    readonly name: string;
    /** Shell command line, e.g. `npm run dev` (yarn / pnpm / bun detected from the lock file). */
    readonly command: string;
    readonly source: ProjectScriptSource;
    /** Absolute cwd to run it in. */
    readonly cwd: string;
    /** Heuristic: dev / watch / serve / start style commands that do not finish by themselves. */
    readonly longRunning: boolean;
}

/** Parsed from the process output (OSC 133 / 633 / 7), pushed to the frontend. */
export type ShellEvent =
    | { readonly processId: number; readonly kind: 'prompt'; readonly time: number }
    | { readonly processId: number; readonly kind: 'commandStarted'; readonly command: string; readonly time: number }
    | {
        readonly processId: number; readonly kind: 'commandFinished'; readonly exitCode: number | undefined; readonly time: number;
        /** Project of the shell (normalized absolute root), so another project's frontend can report the failure. */
        readonly projectRoot?: string;
    }
    | { readonly processId: number; readonly kind: 'cwd'; readonly cwd: string; readonly time: number }
    | { readonly processId: number; readonly kind: 'exit'; readonly exitCode: number | undefined; readonly signal?: string; readonly time: number };

export interface ShellState {
    readonly processId: number;
    readonly alive: boolean;
    readonly cwd?: string;
    /** A command runs now (between commandStarted and commandFinished). */
    readonly runningCommand?: string;
    readonly lastExitCode?: number;
    /** Shell reached its first prompt. */
    readonly ready: boolean;
}

export const ForgeTerminalServer = Symbol('ForgeTerminalServer');
export interface ForgeTerminalServer extends RpcServer<ForgeTerminalClient> {
    /**
     * Random id of this backend instance (generated once per backend process). Process ids saved with the
     * same id are still meaningful (window reload, a project view re-created after hibernation).
     */
    getInstanceId(): Promise<string>;
    /** Keep one ready shell for the project root (+1 reserve). Idempotent; cheap to call repeatedly. */
    warm(root: string): Promise<void>;
    /** Stop the warm shells of a project (hibernated project, stage 4). Running terminals are kept. */
    releaseWarm(root: string): Promise<void>;
    /**
     * A shell for `options.cwd`: from the warm pool when the cwd and profile match and no env is given,
     * otherwise spawned now. Refills the pool in the background. Runs `options.command` once ready.
     */
    acquire(options: SpawnOptions): Promise<AcquiredShell>;
    /** Types a command line into a shell (after its prompt is ready) followed by Enter. */
    runCommand(processId: number, command: string): Promise<void>;
    /** Sends Ctrl+C. */
    interrupt(processId: number): Promise<void>;
    kill(processId: number): Promise<void>;
    /** Kills every shell of the project (`SpawnOptions.projectRoot`) and releases its warm shells (project closed). */
    killProject(root: string): Promise<void>;
    /** State of live shells, e.g. after a window reload to re-sync indicators. Unknown ids are omitted. */
    getStates(processIds: readonly number[]): Promise<ShellState[]>;
    /** Scripts of the project (package.json, Makefile, .vscode/tasks.json, composer.json, Cargo.toml, …). */
    listScripts(root: string): Promise<ProjectScript[]>;
    /** Are the root package.json's dependencies in node_modules? Watches the root afterwards. */
    checkDependencies(root: string): Promise<DependencyStatus>;
    listProfiles(): Promise<ShellProfile[]>;
}

export const ForgeTerminalClient = Symbol('ForgeTerminalClient');
export interface ForgeTerminalClient {
    onShellEvent(event: ShellEvent): void;
    /** A script source file changed (package.json edited…): the frontend calls listScripts again. */
    onScriptsChanged(root: string): void;
    /** package.json, a lock file or node_modules changed: the frontend calls checkDependencies again. */
    onDependenciesChanged(root: string): void;
}
