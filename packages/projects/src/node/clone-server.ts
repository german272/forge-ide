import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { injectable } from '@theia/core/shared/inversify';
import { CloneOutputBuffer, overallClonePercent, parseProgressLine } from '../common/clone-progress.js';
import { CloneClient, CloneProgress, CloneRequest, CloneServer } from '../common/clone-protocol.js';
import { suggestCloneDestination } from './clone-destination.js';

/** Progress notifications at most this often per clone (git rewrites its line many times a second). */
const PROGRESS_INTERVAL_MS = 100;

interface RunningClone {
    readonly process: ChildProcess;
    cancelled: boolean;
}

/**
 * `git clone --progress` for «Clone repository». One instance per frontend connection; its clones
 * are stopped when the connection closes (git removes the half-cloned folder it created itself).
 */
@injectable()
export class CloneServerImpl implements CloneServer {

    protected client: CloneClient | undefined;
    protected nextId = 1;
    protected readonly running = new Map<number, RunningClone>();

    setClient(client: CloneClient | undefined): void {
        this.client = client;
    }

    async suggestDestination(url: string, parentDir: string): Promise<string> {
        return suggestCloneDestination(url, parentDir, candidate => fs.existsSync(candidate));
    }

    async clone(request: CloneRequest): Promise<number> {
        const cloneId = this.nextId++;
        const url = request.url.trim();
        const destination = request.destination;
        if (!url || !path.isAbsolute(destination)) {
            // Report asynchronously, after the frontend got the id.
            setTimeout(() => this.client?.onDidFinish(cloneId, destination, !url ? 'No repository URL.' : `Not an absolute folder: ${destination}`));
            return cloneId;
        }
        // No shell; `--` keeps a URL starting with `-` from being read as an option.
        const child = spawn('git', ['clone', '--progress', '--', url, destination], {
            stdio: ['ignore', 'ignore', 'pipe'],
            // Fail instead of waiting for a password prompt nobody can answer.
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
        });
        const clone: RunningClone = { process: child, cancelled: false };
        this.running.set(cloneId, clone);

        const output = new CloneOutputBuffer();
        let lastSent = 0;
        let pending: CloneProgress | undefined;
        let timer: NodeJS.Timeout | undefined;
        const send = () => {
            timer = undefined;
            if (pending) {
                this.client?.onProgress(pending);
                lastSent = Date.now();
                pending = undefined;
            }
        };
        const onLine = (line: string) => {
            const parsed = parseProgressLine(line);
            const percent = parsed ? overallClonePercent(parsed) : undefined;
            pending = { cloneId, message: line.trim(), percent };
            if (timer === undefined) {
                timer = setTimeout(send, Math.max(0, PROGRESS_INTERVAL_MS - (Date.now() - lastSent)));
            }
        };
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk: string) => output.push(chunk).forEach(onLine));

        let finished = false;
        const finish = (error?: string) => {
            if (finished) {
                return;
            }
            finished = true;
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            this.running.delete(cloneId);
            this.client?.onDidFinish(cloneId, destination, error);
        };
        child.on('error', error => finish(`Could not run git: ${error.message}`));
        child.on('close', (code, signal) => {
            output.end();
            if (code === 0) {
                finish();
            } else if (clone.cancelled) {
                finish('Cancelled.');
            } else {
                finish(output.tail() || `git exited with ${signal ? `signal ${signal}` : `code ${code}`}`);
            }
        });
        return cloneId;
    }

    async cancel(cloneId: number): Promise<void> {
        const clone = this.running.get(cloneId);
        if (clone) {
            clone.cancelled = true;
            clone.process.kill('SIGTERM');
        }
    }

    dispose(): void {
        for (const clone of this.running.values()) {
            clone.cancelled = true;
            clone.process.kill('SIGTERM');
        }
        this.running.clear();
        this.client = undefined;
    }
}
