import { randomUUID } from 'crypto';
import { accessSync, constants as fsConstants, readFileSync, statSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { ILogger } from '@theia/core/lib/common/logger';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/common/file-uri';
import URI from '@theia/core/lib/common/uri';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { EnvironmentUtils } from '@theia/core/lib/node/environment-utils';
import type { TerminalProcess } from '@theia/process/lib/node';
import { IShellTerminalServer } from '@theia/terminal/lib/common/shell-terminal-protocol';
import { ShellProcessFactory } from '@theia/terminal/lib/node/shell-process';
import { ShellTerminalServer } from '@theia/terminal/lib/node/shell-terminal-server';
import { ProfilePlatform, detectProfiles, resolveProfile, shellKindOf } from '../common/shell-profiles.js';
import type {
    AcquiredShell, ForgeTerminalClient, ForgeTerminalServer, ProjectScript, ShellEvent, ShellProfile, ShellState, SpawnOptions
} from '../common/terminal-protocol.js';
import { IntegrationFiles, injectShellIntegration, materializeIntegrationScripts } from './shell-integration.js';
import type { DependencyStatus } from '../common/dependency-check.js';
import { DependencyService } from './dependency-service.js';
import { ScriptService } from './script-service.js';
import { SessionEvent, ShellSession } from './shell-session.js';
import { WarmPool } from './warm-pool.js';

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
/** States of exited shells kept for getStates() (after a window reload). */
const MAX_EXITED_STATES = 200;

/** `postCreate` of Theia's ShellTerminalServer is protected; it wires exit notifications to TerminalWidgets. */
interface TheiaTerminalServerInternals {
    postCreate(term: TerminalProcess): void;
}

interface SpawnRequest {
    readonly cwd: string;
    readonly profile?: string;
    readonly cols?: number;
    readonly rows?: number;
    readonly env?: Readonly<Record<string, string>>;
    readonly pooled: boolean;
    /** Normalized project root. */
    readonly projectRoot?: string;
}

/** Pool key of a project root: absolute, without a trailing separator. */
function normalizeRoot(root: string): string {
    return path.resolve(root);
}

function isDirectory(dir: string): boolean {
    try {
        return statSync(dir).isDirectory();
    } catch {
        return false;
    }
}

function isExecutable(file: string): boolean {
    try {
        accessSync(file, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Backend of Forge terminals (one per backend process, shared by all windows): shell processes, the
 * warm pool, shell integration, project scripts and profiles. Each frontend connection talks to it
 * through a ForgeTerminalConnection; shell events go to every connected client.
 */
@injectable()
export class ForgeTerminalBackend implements BackendApplicationContribution {

    @inject(ShellProcessFactory) protected readonly shellFactory!: ShellProcessFactory;
    @inject(EnvironmentUtils) protected readonly environmentUtils!: EnvironmentUtils;
    @inject(EnvVariablesServer) protected readonly envVariables!: EnvVariablesServer;
    @inject(ILogger) protected readonly logger!: ILogger;
    @inject(IShellTerminalServer) @optional() protected readonly theiaTerminalServer: IShellTerminalServer | undefined;

    /** Random id of this backend instance: frontends keep process ids only while it stays the same. */
    protected readonly instanceId: string = randomUUID();
    protected readonly clients = new Set<ForgeTerminalClient>();
    protected readonly sessions = new Map<number, ShellSession>();
    protected readonly exitedStates = new Map<number, ShellState>();
    protected readonly pool = new WarmPool<ShellSession>({
        spawn: root => this.spawnSession({ cwd: root, pooled: true, projectRoot: root }).catch(error => {
            this.logger.warn(`Forge terminal: warm shell for ${root} failed to start: ${error}`);
            return undefined;
        }),
        kill: session => session.kill(),
        isReady: session => session.ready
    });
    protected readonly scripts = new ScriptService(root => this.broadcast(client => client.onScriptsChanged(root)));
    protected readonly dependencies = new DependencyService(root => this.broadcast(client => client.onDependenciesChanged(root)));
    protected readonly platform = process.platform as ProfilePlatform;

    protected integrationFiles: Promise<IntegrationFiles | undefined> | undefined;
    protected profilesCache: ShellProfile[] | undefined;
    protected stopped = false;

    initialize(): void {
        // Written in the background at startup; spawns wait for it.
        this.getIntegrationFiles();
    }

    onStop(): void {
        this.stopped = true;
        this.pool.dispose();
        this.scripts.dispose();
        this.dependencies.dispose();
    }

    addClient(client: ForgeTerminalClient): void {
        this.clients.add(client);
    }

    removeClient(client: ForgeTerminalClient): void {
        this.clients.delete(client);
    }

    // -------------------------------------------------------------------------------------------
    // ForgeTerminalServer

    async getInstanceId(): Promise<string> {
        return this.instanceId;
    }

    async warm(root: string): Promise<void> {
        if (!this.stopped && isDirectory(root)) {
            this.pool.warm(normalizeRoot(root));
        }
    }

    async releaseWarm(root: string): Promise<void> {
        this.pool.release(normalizeRoot(root));
    }

    async acquire(options: SpawnOptions): Promise<AcquiredShell> {
        const projectRoot = options.projectRoot !== undefined ? normalizeRoot(options.projectRoot) : undefined;
        let session = this.takeFromPool(options);
        const fromPool = session !== undefined;
        if (session) {
            session.pooled = false;
            if (projectRoot !== undefined) {
                session.projectRoot = projectRoot;
            }
            session.resize(options.cols, options.rows);
            this.replayState(session);
        } else {
            session = await this.spawnSession({ ...options, pooled: false, projectRoot });
        }
        if (options.command) {
            session.runCommand(options.command);
        }
        return { processId: session.processId, pid: session.pid, shell: session.shell, fromPool, shellIntegration: session.integration };
    }

    async runCommand(processId: number, command: string): Promise<void> {
        this.sessions.get(processId)?.runCommand(command);
    }

    async interrupt(processId: number): Promise<void> {
        this.sessions.get(processId)?.write('\x03');
    }

    async kill(processId: number): Promise<void> {
        this.sessions.get(processId)?.kill();
    }

    async killProject(root: string): Promise<void> {
        const key = normalizeRoot(root);
        // Idle pool shells are killed by the pool itself.
        this.pool.release(key);
        for (const session of [...this.sessions.values()]) {
            if (!session.pooled && session.projectRoot === key) {
                session.kill();
            }
        }
    }

    async getStates(processIds: readonly number[]): Promise<ShellState[]> {
        const states: ShellState[] = [];
        for (const id of processIds) {
            const state = this.sessions.get(id)?.state ?? this.exitedStates.get(id);
            if (state) {
                states.push(state);
            }
        }
        return states;
    }

    async listScripts(root: string): Promise<ProjectScript[]> {
        return this.scripts.list(normalizeRoot(root));
    }

    async checkDependencies(root: string): Promise<DependencyStatus> {
        return this.dependencies.check(normalizeRoot(root));
    }

    async listProfiles(): Promise<ShellProfile[]> {
        this.profilesCache = this.detectProfiles();
        return this.profilesCache;
    }

    // -------------------------------------------------------------------------------------------

    protected profiles(): ShellProfile[] {
        if (!this.profilesCache) {
            this.profilesCache = this.detectProfiles();
        }
        return this.profilesCache;
    }

    protected detectProfiles(): ShellProfile[] {
        let etcShells: string[] = [];
        if (this.platform !== 'win32') {
            try {
                etcShells = readFileSync('/etc/shells', 'utf8').split(/\r?\n/);
            } catch {
                // No /etc/shells.
            }
        }
        return detectProfiles({ platform: this.platform, env: process.env, etcShells, exists: isExecutable });
    }

    /** A pool shell when the request matches what pool shells are: default profile, project root, no env. */
    protected takeFromPool(options: SpawnOptions): ShellSession | undefined {
        if (options.env && Object.keys(options.env).length > 0) {
            return undefined;
        }
        if (options.profile !== undefined) {
            const requested = resolveProfile(this.profiles(), options.profile, this.platform);
            if (!requested?.isDefault) {
                return undefined;
            }
        }
        return this.pool.take(normalizeRoot(options.cwd));
    }

    /** Events a pool shell produced while idle were not sent: tell the frontend its cwd and that it is at a prompt. */
    protected replayState(session: ShellSession): void {
        setImmediate(() => {
            const time = Date.now();
            const cwd = session.currentCwd;
            if (cwd) {
                this.emit({ processId: session.processId, kind: 'cwd', cwd, time });
            }
            if (session.ready && session.alive) {
                this.emit({ processId: session.processId, kind: 'prompt', time });
            }
        });
    }

    protected getIntegrationFiles(): Promise<IntegrationFiles | undefined> {
        if (!this.integrationFiles) {
            this.integrationFiles = this.envVariables.getConfigDirUri()
                .then(uri => materializeIntegrationScripts(FileUri.fsPath(uri)))
                .catch(error => {
                    this.logger.warn(`Forge terminal: shell integration scripts are not available: ${error}`);
                    return undefined;
                });
        }
        return this.integrationFiles;
    }

    protected async spawnSession(request: SpawnRequest): Promise<ShellSession> {
        if (this.stopped) {
            throw new Error('The backend is stopping');
        }
        const files = await this.getIntegrationFiles();
        const profile = resolveProfile(this.profiles(), request.profile, this.platform);
        const shell = profile?.path ?? (this.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
        const kind = shellKindOf(shell);
        const cwd = isDirectory(request.cwd) ? request.cwd : os.homedir();

        const env = this.environmentUtils.mergeProcessEnv(request.env ? { ...request.env } : undefined);
        if (this.theiaTerminalServer instanceof ShellTerminalServer) {
            // Environment contributed by plugins (EnvironmentVariableCollection), as for Theia terminals.
            this.theiaTerminalServer.applyToProcessEnvironment(URI.fromFilePath(cwd), env);
        }
        const launch = injectShellIntegration(kind, shell, profile?.args ?? [], env, files);

        const term = this.shellFactory({
            shell: launch.shell,
            args: launch.args,
            rootURI: FileUri.create(cwd).toString(),
            cols: request.cols ?? DEFAULT_COLS,
            rows: request.rows ?? DEFAULT_ROWS,
            env: launch.env,
            strictEnv: true,
            enableShellIntegration: false
        });
        let session: ShellSession;
        try {
            session = new ShellSession(term, {
                shell: launch.shell, integration: launch.integration, pooled: request.pooled, projectRoot: request.projectRoot
            },
                (source, event) => this.onSessionEvent(source, event));
        } catch (error) {
            term.kill();
            throw new Error(`Failed to start ${launch.shell}: ${error}`);
        }
        this.sessions.set(session.processId, session);
        this.notifyTheiaOnExit(term);
        return session;
    }

    /** TerminalWidgets attached to our processes learn about their exit like for Theia-created terminals. */
    protected notifyTheiaOnExit(term: TerminalProcess): void {
        const server = this.theiaTerminalServer as unknown as Partial<TheiaTerminalServerInternals> | undefined;
        if (server && typeof server.postCreate === 'function') {
            try {
                server.postCreate(term);
            } catch (error) {
                this.logger.debug(`Forge terminal: could not register exit notifications: ${error}`);
            }
        }
    }

    protected onSessionEvent(session: ShellSession, event: SessionEvent): void {
        if (event.kind === 'exit') {
            this.sessions.delete(session.processId);
            if (session.pooled) {
                this.pool.onExit(session, session.ready);
                return;
            }
        }
        if (session.pooled) {
            return;
        }
        if (event.kind === 'exit') {
            this.rememberExited(session.state);
        }
        const time = Date.now();
        const processId = session.processId;
        switch (event.kind) {
            case 'prompt':
                this.emit({ processId, kind: 'prompt', time });
                break;
            case 'commandStarted':
                this.emit({ processId, kind: 'commandStarted', command: event.command, time });
                break;
            case 'commandFinished':
                this.emit(session.projectRoot !== undefined
                    ? { processId, kind: 'commandFinished', exitCode: event.exitCode, time, projectRoot: session.projectRoot }
                    : { processId, kind: 'commandFinished', exitCode: event.exitCode, time });
                break;
            case 'cwd':
                this.emit({ processId, kind: 'cwd', cwd: event.cwd, time });
                break;
            case 'exit':
                this.emit(event.signal !== undefined
                    ? { processId, kind: 'exit', exitCode: event.exitCode, signal: event.signal, time }
                    : { processId, kind: 'exit', exitCode: event.exitCode, time });
                break;
        }
    }

    protected rememberExited(state: ShellState): void {
        this.exitedStates.set(state.processId, state);
        if (this.exitedStates.size > MAX_EXITED_STATES) {
            const oldest = this.exitedStates.keys().next().value;
            if (oldest !== undefined) {
                this.exitedStates.delete(oldest);
            }
        }
    }

    protected emit(event: ShellEvent): void {
        this.broadcast(client => client.onShellEvent(event));
    }

    protected broadcast(send: (client: ForgeTerminalClient) => void): void {
        for (const client of this.clients) {
            try {
                send(client);
            } catch (error) {
                this.logger.debug(`Forge terminal: failed to notify a client: ${error}`);
            }
        }
    }
}

/** ForgeTerminalServer of one frontend connection: registers its client with the shared backend. */
export class ForgeTerminalConnection implements ForgeTerminalServer {

    protected client: ForgeTerminalClient | undefined;

    constructor(protected readonly backend: ForgeTerminalBackend) { }

    setClient(client: ForgeTerminalClient | undefined): void {
        if (this.client) {
            this.backend.removeClient(this.client);
        }
        this.client = client;
        if (client) {
            this.backend.addClient(client);
        }
    }

    getClient(): ForgeTerminalClient | undefined {
        return this.client;
    }

    /** The connection closed: stop sending events to it. Shells keep running (a reloaded window re-attaches). */
    dispose(): void {
        this.setClient(undefined);
    }

    getInstanceId(): Promise<string> {
        return this.backend.getInstanceId();
    }

    warm(root: string): Promise<void> {
        return this.backend.warm(root);
    }

    releaseWarm(root: string): Promise<void> {
        return this.backend.releaseWarm(root);
    }

    acquire(options: SpawnOptions): Promise<AcquiredShell> {
        return this.backend.acquire(options);
    }

    runCommand(processId: number, command: string): Promise<void> {
        return this.backend.runCommand(processId, command);
    }

    interrupt(processId: number): Promise<void> {
        return this.backend.interrupt(processId);
    }

    kill(processId: number): Promise<void> {
        return this.backend.kill(processId);
    }

    killProject(root: string): Promise<void> {
        return this.backend.killProject(root);
    }

    getStates(processIds: readonly number[]): Promise<ShellState[]> {
        return this.backend.getStates(processIds);
    }

    listScripts(root: string): Promise<ProjectScript[]> {
        return this.backend.listScripts(root);
    }

    checkDependencies(root: string): Promise<DependencyStatus> {
        return this.backend.checkDependencies(root);
    }

    listProfiles(): Promise<ShellProfile[]> {
        return this.backend.listProfiles();
    }
}
