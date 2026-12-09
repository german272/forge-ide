import { spawn } from 'child_process';
import { displayCommandLine } from '../../common/console-mask.js';
import type { GitConsoleLog } from './console-log.js';

/** How a command shows in the Console: with output, one dimmed line, or not at all. */
export type GitLogMode = 'full' | 'background' | 'none';

export interface GitRunOptions {
    readonly cwd: string;
    readonly args: readonly string[];
    /** Extra environment (askpass, GIT_INDEX_FILE, …). */
    readonly env?: Readonly<Record<string, string>>;
    readonly input?: string | Buffer;
    /** Read-only command: adds --no-optional-locks so git never rewrites the index behind the user. */
    readonly readOnly?: boolean;
    readonly log?: { readonly console: GitConsoleLog; readonly repo: string; readonly mode: GitLogMode };
    /** Kill the command after this long (reads); undefined = no limit (network commands wait for askpass). */
    readonly timeoutMs?: number;
    /** Called with the Console entry id once the command started (askpass adds info lines to it). */
    readonly onConsoleEntry?: (entryId: number) => void;
    /**
     * Abort = stop git and everything it started (hooks: husky, lint-staged, test runners): git runs in its
     * own process group, which gets SIGTERM, then SIGKILL after CANCEL_KILL_AFTER_MS.
     */
    readonly signal?: AbortSignal;
}

export const CANCEL_KILL_AFTER_MS = 2000;
export const CANCELLED_TEXT = '\nCancelled\n';

export interface GitRunResult {
    readonly code: number;
    readonly stdout: string;
    readonly stdoutBuffer: Buffer;
    readonly stderr: string;
    readonly durationMs: number;
}

/** Environment variables that would point git at another repository / index than the one we run in. */
const REDIRECTING_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_CEILING_DIRECTORIES', 'GIT_EXEC_PATH_OVERRIDE'];

export function gitEnv(extra?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of REDIRECTING_ENV) {
        delete env[key];
    }
    // Inside Electron the backend may itself run with ELECTRON_RUN_AS_NODE; git hooks must not inherit it.
    delete env.ELECTRON_RUN_AS_NODE;
    env.LC_ALL = 'C';
    env.LANGUAGE = 'C';
    env.GIT_TERMINAL_PROMPT = '0';
    // Merge / pull / rebase must never wait for an editor.
    env.GIT_EDITOR = 'true';
    env.GIT_SEQUENCE_EDITOR = 'true';
    env.GIT_MERGE_AUTOEDIT = 'no';
    env.GIT_PAGER = 'cat';
    return extra ? { ...env, ...extra } : env;
}

/** Options every command gets: stable, parse-friendly output regardless of the user's config. */
const GLOBAL_ARGS = ['-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'log.showSignature=false'];

export function runGit(options: GitRunOptions): Promise<GitRunResult> {
    const args = [...GLOBAL_ARGS, ...(options.readOnly ? ['--no-optional-locks'] : []), ...options.args];
    const started = Date.now();
    const log = options.log && options.log.mode !== 'none' ? options.log : undefined;
    const entryId = log ? log.console.start(log.repo, displayCommandLine(options.args), log.mode === 'background') : undefined;
    if (entryId !== undefined) {
        options.onConsoleEntry?.(entryId);
    }
    return new Promise(resolve => {
        const stdout: Buffer[] = [];
        let stderr = '';
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (code: number, extraError?: string): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (extraError) {
                stderr += extraError;
                if (entryId !== undefined) {
                    log?.console.append(entryId, 'stderr', extraError);
                }
            }
            const durationMs = Date.now() - started;
            if (entryId !== undefined) {
                log?.console.finish(entryId, code, durationMs);
            }
            const buffer = Buffer.concat(stdout);
            resolve({ code, stdout: buffer.toString('utf8'), stdoutBuffer: buffer, stderr, durationMs });
        };
        const signal = options.signal;
        if (signal?.aborted) {
            finish(-1, CANCELLED_TEXT);
            return;
        }
        let child: ReturnType<typeof spawn>;
        try {
            child = spawn('git', args, {
                cwd: options.cwd, env: gitEnv(options.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: signal !== undefined
            });
        } catch (error) {
            finish(-1, String(error));
            return;
        }
        if (signal) {
            let killTimer: ReturnType<typeof setTimeout> | undefined;
            const killGroup = (sig: NodeJS.Signals): void => {
                try {
                    process.kill(-child.pid!, sig);
                } catch {
                    child.kill(sig);
                }
            };
            const onAbort = (): void => {
                stderr += CANCELLED_TEXT;
                killGroup('SIGTERM');
                killTimer = setTimeout(() => killGroup('SIGKILL'), CANCEL_KILL_AFTER_MS);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            child.on('close', () => {
                signal.removeEventListener('abort', onAbort);
                clearTimeout(killTimer);
            });
        }
        if (options.timeoutMs !== undefined) {
            timer = setTimeout(() => {
                child.kill('SIGKILL');
                finish(-1, `\ngit timed out after ${options.timeoutMs} ms\n`);
            }, options.timeoutMs);
        }
        child.stdout?.on('data', (chunk: Buffer) => {
            stdout.push(chunk);
            if (entryId !== undefined && log?.mode === 'full') {
                log.console.append(entryId, 'stdout', chunk.toString('utf8'));
            }
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            stderr += text;
            if (entryId !== undefined && log?.mode === 'full') {
                log.console.append(entryId, 'stderr', text);
            }
        });
        child.on('error', error => finish(-1, `${error.message}\n`));
        child.on('close', (code, signal) => finish(code ?? (signal ? 128 : -1)));
        child.stdin?.on('error', () => undefined);
        if (options.input !== undefined) {
            child.stdin?.end(options.input);
        } else {
            child.stdin?.end();
        }
    });
}

/** stderr, else stdout, trimmed: the message to show for a failed command. */
export function errorText(result: GitRunResult): string {
    return (result.stderr.trim() || result.stdout.trim() || `git exited with code ${result.code}`);
}

export function combinedOutput(...results: readonly GitRunResult[]): string {
    return results.map(r => [r.stdout, r.stderr].filter(Boolean).join('')).join('').trim();
}
