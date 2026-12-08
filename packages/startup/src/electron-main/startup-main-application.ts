import { injectable } from '@theia/core/shared/inversify';
import { fork } from 'child_process';
import type { ChildProcess, ForkOptions } from 'child_process';
import * as net from 'net';
import { app, session } from '@theia/core/electron-shared/electron';
import { ForgeProjectsMainApplication } from '@forge/projects/lib/electron-main/forge-projects-main-application';
import { backendArgsWithPort, EARLY_FRONTEND_ENV, isBackendRequest, isEarlyFrontendEnabled } from '../common/early-frontend.js';
import { backendExecArgv } from '../common/process-flags.js';

/**
 * Forge's Electron main application (projects → layout → Theia) with the startup changes of packages/startup:
 * - the backend's V8 flags (common/process-flags.ts) go through the fork's `execArgv`, not `NODE_OPTIONS`, so
 *   terminals and plugin hosts spawned by the backend don't inherit them;
 * - the frontend starts loading while the backend starts (common/early-frontend.ts).
 */
@injectable()
export class StartupMainApplication extends ForgeProjectsMainApplication {

    protected override async getForkOptions(): Promise<ForkOptions> {
        const options = await super.getForkOptions();
        return { ...options, execArgv: backendExecArgv(options.execArgv ?? process.execArgv, process.env) };
    }

    protected override async startBackend(): Promise<number> {
        if (!isEarlyFrontendEnabled(process.argv, process.env)) {
            return super.startBackend();
        }
        const port = await reserveLocalPort();
        // As in Theia: the forked backend learns that it serves an Electron frontend.
        process.env.THEIA_ELECTRON_VERSION = process.versions.electron;
        const backend = fork(this.globals.THEIA_BACKEND_MAIN_PATH,
            backendArgsWithPort(this.processArgv.getProcessArgvWithoutBin(), port), await this.getForkOptions());
        app.on('quit', () => killBackend(backend));
        // A quit during startup kills the backend before it listens: that is not a failed start.
        app.once('before-quit', () => this.startupRestartPending = true);
        const listening = new Promise<number>((resolve, reject) => {
            backend.on('message', (address: { port?: number }) => resolve(Number(address?.port)));
            backend.on('error', reject);
            backend.on('exit', code => reject(new Error(`the backend exited with code ${code}`)));
        });
        this.holdBackendRequests(port, listening);
        listening.then(actual => {
            if (actual !== port) {
                this.restartSequentially(`the backend listens on ${actual} instead of the reserved port ${port}`);
            }
        }, error => this.restartSequentially(String(error)));
        return port;
    }

    /**
     * Theia awaits the token cookie before it opens any window. Since Electron 45 the frontend's requests carry the
     * token in a header (`addElectronSecurityTokenHeader`), the cookie is only a fallback for webviews; right after
     * `ready` setting it waits ~100 ms for the cookie store of a fresh profile. Set it in the background instead.
     */
    protected override async attachElectronSecurityToken(port: number): Promise<void> {
        if (!isEarlyFrontendEnabled(process.argv, process.env)) {
            return super.attachElectronSecurityToken(port);
        }
        this.electronSecurityTokenService.addElectronSecurityTokenHeader(port);
        this.electronSecurityTokenService.setElectronSecurityTokenCookie(`http://localhost:${port}`)
            .catch(error => console.error('Forge startup: could not set the security token cookie', error));
    }

    /** Requests of the frontend to the backend wait in Electron until the backend listens. */
    protected holdBackendRequests(port: number, listening: Promise<number>): void {
        app.whenReady().then(() => {
            const webRequest = session.defaultSession.webRequest;
            let held = true;
            webRequest.onBeforeRequest({ urls: ['*://localhost/*', '*://127.0.0.1/*'] }, (details, callback) => {
                if (!held || !isBackendRequest(details.url, port)) {
                    callback({});
                    return;
                }
                listening.then(() => callback({}), () => callback({ cancel: true }));
            });
            const release = (): void => {
                held = false;
                webRequest.onBeforeRequest(null);
            };
            listening.then(release, release);
        });
    }

    protected startupRestartPending = false;

    /** The backend could not start on the reserved port: start once more the way Theia does. */
    protected restartSequentially(reason: string): void {
        if (this.startupRestartPending) {
            return;
        }
        this.startupRestartPending = true;
        console.error(`Forge startup: ${reason}; restarting without the early frontend`);
        process.env[EARLY_FRONTEND_ENV] = '0';
        app.relaunch();
        app.exit(1);
    }
}

/** A free TCP port on the loopback interface; the backend binds it a few milliseconds later. */
function reserveLocalPort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 0;
            server.close(() => port ? resolve(port) : reject(new Error('no port')));
        });
    });
}

/** Same as Theia: the backend is a process group leader and has to be killed explicitly. */
function killBackend(backend: ChildProcess): void {
    if (backend.exitCode === null && backend.signalCode === null && backend.pid) {
        try {
            process.kill(backend.pid);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
                throw error;
            }
        }
    }
}
