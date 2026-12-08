/**
 * The `vscode.git` facade: a VS Code extension with the id of VS Code's built-in Git extension (publisher
 * "vscode", name "git"), which is not installed in Forge. Plugins that want Git (GitLens…) find it through
 * `extensions.getExtension('vscode.git')` and get the API v1 (`exports.getAPI(1)`); the state behind it comes
 * from Forge's own Git integration (packages/git, see src/common/facade). Also serves `git:` URIs (file content
 * at a revision) that such plugins open in diffs.
 *
 * Built by build.mjs into plugins/vscode.git (bundled with the shared facade logic; `@theia/plugin` is the
 * `vscode` module of the plugin host).
 */
import * as vscode from '@theia/plugin';
import { spawn } from 'child_process';
import * as fs from 'fs';
import { FacadeEmitter, FacadeGitResult, FacadeHost, GitFacadeApi } from '../../src/common/facade/facade-api.js';
import { resolveGitPath } from '../../src/common/facade/facade-paths.js';
import { FacadeSnapshot, GitFacadeCommands } from '../../src/common/facade/facade-protocol.js';
import type { API, FacadeUri, GitExtension } from '../../src/common/facade/git-api.js';
import { GIT_URI_SCHEME } from '../../src/common/facade/git-uri.js';

/** Environment variables that would point git at another repository / index than the one it runs in. */
const REDIRECTING_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'ELECTRON_RUN_AS_NODE'];

function gitEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of REDIRECTING_ENV) {
        delete env[key];
    }
    env.LC_ALL = 'C';
    env.GIT_TERMINAL_PROMPT = '0';
    env.GIT_PAGER = 'cat';
    env.GIT_EDITOR = 'true';
    return env;
}

function isExecutable(path: string): boolean {
    try {
        fs.accessSync(path, fs.constants.X_OK);
        return fs.statSync(path).isFile();
    } catch {
        return false;
    }
}

function runGit(gitPath: string, cwd: string, args: readonly string[], input?: string): Promise<FacadeGitResult> {
    return new Promise((resolve, reject) => {
        const child = spawn(gitPath, args, { cwd, env: gitEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
        child.on('error', reject);
        child.on('close', code => resolve({ code: code ?? -1, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString('utf8') }));
        child.stdin.on('error', () => undefined);
        child.stdin.end(input);
    });
}

function createHost(gitPath: string): FacadeHost {
    return {
        gitPath,
        fileUri: (fsPath: string): FacadeUri => vscode.Uri.file(fsPath),
        createEmitter<T>(): FacadeEmitter<T> {
            const emitter = new vscode.EventEmitter<T>();
            return { event: emitter.event, fire: value => emitter.fire(value), dispose: () => emitter.dispose() };
        },
        executeCommand: <T>(id: string, ...args: unknown[]): Promise<T | undefined> => Promise.resolve(vscode.commands.executeCommand<T>(id, ...args)),
        runGit: (cwd, args, options) => runGit(gitPath, cwd, args, options?.input)
    };
}

function isSnapshot(value: unknown): value is FacadeSnapshot {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return Array.isArray(record.roots) && Array.isArray(record.repositories);
}

/** Read-only `git:` file system: `git show <ref>:<path>` of the file in the URI's query. */
class GitFileSystemProvider implements vscode.FileSystemProvider {

    protected readonly onDidChangeFileEmitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    readonly onDidChangeFile = this.onDidChangeFileEmitter.event;

    constructor(protected readonly api: GitFacadeApi) { }

    watch(): vscode.Disposable {
        return new vscode.Disposable(() => undefined);
    }

    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
        return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: await this.api.gitUriSize(uri) };
    }

    readFile(uri: vscode.Uri): Promise<Uint8Array> {
        return this.api.readGitUri(uri);
    }

    readDirectory(): [string, vscode.FileType][] {
        throw vscode.FileSystemError.NoPermissions('git: URIs are files');
    }

    createDirectory(): void {
        throw vscode.FileSystemError.NoPermissions('git: URIs are read-only');
    }

    writeFile(): void {
        throw vscode.FileSystemError.NoPermissions('git: URIs are read-only');
    }

    delete(): void {
        throw vscode.FileSystemError.NoPermissions('git: URIs are read-only');
    }

    rename(): void {
        throw vscode.FileSystemError.NoPermissions('git: URIs are read-only');
    }
}

export function activate(context: vscode.ExtensionContext): GitExtension {
    const gitPath = resolveGitPath(vscode.workspace.getConfiguration('git').get<unknown>('path'), process.env.PATH, isExecutable);
    const api = new GitFacadeApi(createHost(gitPath));
    let apiRequests = 0;

    context.subscriptions.push(
        // Registered before GET_STATE is asked: the frontend pushes changes from then on.
        vscode.commands.registerCommand(GitFacadeCommands.DID_CHANGE, (snapshot: unknown) => {
            if (isSnapshot(snapshot)) {
                api.applySnapshot(snapshot);
            }
        }),
        vscode.workspace.registerFileSystemProvider(GIT_URI_SCHEME, new GitFileSystemProvider(api), { isReadonly: true, isCaseSensitive: true }),
        vscode.commands.registerCommand(GitFacadeCommands.SHOW_REPOSITORIES, async () => {
            await api.initialize();
            await vscode.window.showInformationMessage(`Git Facade: ${api.describe()} · git ${gitPath} · getAPI calls: ${apiRequests}`);
        })
    );
    api.initialize().catch(error => console.error('[vscode.git facade]', error));

    const enablement = new vscode.EventEmitter<boolean>();
    context.subscriptions.push(enablement);
    return {
        enabled: true,
        onDidChangeEnablement: enablement.event,
        getAPI(version: 1): API {
            if (version !== 1) {
                throw new Error(`No API version ${String(version)} found.`);
            }
            apiRequests++;
            return api;
        }
    };
}

export function deactivate(): void {
    // Subscriptions are disposed by the plugin host.
}
