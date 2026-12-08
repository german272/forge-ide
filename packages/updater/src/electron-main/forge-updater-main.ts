import { promises as fs, constants as fsConstants } from 'fs';
import * as path from 'path';
import { app } from '@theia/core/electron-shared/electron';
import { inject, injectable } from '@theia/core/shared/inversify';
import type { RpcProxy } from '@theia/core/lib/common/messaging/proxy-factory';
import { ElectronMainApplicationContribution, ElectronMainApplicationGlobals } from '@theia/core/lib/electron-main/electron-main-application';
import { UPDATE_ENV, UpdateClient, UpdateSettings, UpdateState } from '../common/update-protocol.js';
import type { UpdaterCore } from '../node/updater-core.js';

/** Test hook for e2e tests: `globalThis.__forgeUpdaterTest` in the main process. */
export interface ForgeUpdaterTestHook {
    state(): UpdateState;
    currentVersion(): Promise<string>;
    check(): Promise<UpdateState>;
    /** Settles when the running download is over. */
    downloadDone(): Promise<UpdateState | undefined>;
    options(): Promise<Readonly<Record<string, unknown>>>;
}

/**
 * The updater in Electron main: one per app, shared by every project view (each view's RPC connection registers
 * its client and receives every state). The core (`node/updater-core`) and its operations are loaded on first
 * use: app start only schedules the first automatic check (30 s later).
 */
@injectable()
export class ForgeUpdaterMain implements ElectronMainApplicationContribution {

    @inject(ElectronMainApplicationGlobals)
    protected readonly globals!: ElectronMainApplicationGlobals;

    protected readonly clients = new Set<RpcProxy<UpdateClient>>();
    protected corePromise: Promise<UpdaterCore> | undefined;
    protected settings: UpdateSettings | undefined;

    onStart(): void {
        (globalThis as { __forgeUpdaterTest?: ForgeUpdaterTestHook }).__forgeUpdaterTest = {
            state: () => this.peekState(),
            currentVersion: async () => (await this.core()).options.currentVersion,
            check: async () => (await this.core()).check(true),
            downloadDone: async () => (await this.core()).downloadDone,
            options: async () => ({ ...(await this.core()).options })
        };
        // Off the startup path: reading package.json and wiring the core happens after the first frame.
        setTimeout(() => {
            this.core().then(core => core.start(), error => console.error('Forge updater: start failed', error));
        }, 1_000);
    }

    onStop(): void {
        this.loadedCore?.dispose();
    }

    addClient(client: RpcProxy<UpdateClient>): void {
        this.clients.add(client);
    }

    removeClient(client: RpcProxy<UpdateClient>): void {
        this.clients.delete(client);
    }

    async configure(settings: UpdateSettings): Promise<void> {
        this.settings = settings;
        (await this.core()).configure(settings);
    }

    async core(): Promise<UpdaterCore> {
        if (!this.corePromise) {
            this.corePromise = this.createCore();
            this.corePromise.then(core => {
                this.loadedCore = core;
            }, () => {
                this.corePromise = undefined;
            });
        }
        return this.corePromise;
    }

    protected loadedCore: UpdaterCore | undefined;

    protected peekState(): UpdateState {
        return this.loadedCore?.state ?? { kind: 'idle' };
    }

    protected async createCore(): Promise<UpdaterCore> {
        const [{ UpdaterCore: Core }, config, http, verification, tools, swap] = await Promise.all([
            import('../node/updater-core.js'),
            import('../node/update-config.js'),
            import('../node/http-client.js'),
            import('../node/file-verification.js'),
            import('../node/bundle-tools.js'),
            import('../node/bundle-swap.js')
        ]);
        let packageJson: unknown = {};
        try {
            packageJson = JSON.parse(await fs.readFile(path.join(this.globals.THEIA_APP_PROJECT_PATH, 'package.json'), 'utf8'));
        } catch (error) {
            console.warn('Forge updater: cannot read the app package.json', error);
        }
        const env = process.env;
        const feed = config.resolveUpdateConfig(packageJson, env, process.platform);
        const install = config.resolveInstallTarget(app.isPackaged, app.getPath('exe'), env);
        const stagingDir = config.stagingDirFor(install.blockedReason ? undefined : install.target, app.getPath('userData'));
        // Packaged: ~/Library/Logs/Forge IDE; a development build and tests (a fake feed) keep it in the profile.
        let logsDir = path.join(app.getPath('userData'), 'logs');
        if (app.isPackaged && !env[UPDATE_ENV.API_BASE]) {
            try {
                logsDir = app.getPath('logs');
            } catch {
                // keep the profile folder
            }
        }
        const core = new Core({
            currentVersion: feed.currentVersion,
            arch: process.arch,
            ...(feed.repository ? { repository: feed.repository } : {}),
            apiBase: feed.apiBase,
            ...(feed.disabledReason ? { disabledReason: feed.disabledReason } : {}),
            ...(install.target ? { installTarget: install.target } : {}),
            ...(install.blockedReason ? { installBlockedReason: install.blockedReason } : {}),
            stagingDir,
            logFile: path.join(logsDir, 'update.log'),
            pid: process.pid,
            relaunch: env[UPDATE_ENV.TEST_RELAUNCH] !== '0'
        }, {
            fetchJson: url => http.fetchJson(url),
            fetchText: url => http.fetchText(url),
            download: (url, dest, onProgress) => http.downloadFile(url, dest, onProgress),
            verifyFile: (file, expected) => verification.verifyDownloadedFile(file, expected),
            unpack: (zip, dir) => tools.unpackAppZip(zip, dir),
            verifySignature: bundle => tools.verifyCodeSignature(bundle),
            bundleVersion: bundle => tools.bundleVersion(bundle),
            resetDir: async dir => {
                await fs.rm(dir, { recursive: true, force: true });
                await fs.mkdir(dir, { recursive: true });
            },
            removeFile: file => fs.rm(file, { force: true }),
            isWritableDir: async dir => {
                try {
                    await fs.access(dir, fsConstants.W_OK);
                    return true;
                } catch {
                    return false;
                }
            },
            startSwap: async plan => {
                const script = await swap.startSwapScript(plan);
                console.info(`Forge updater: installing ${plan.newApp} → ${plan.targetApp} after exit (${script}, log ${plan.logFile})`);
            },
            quit: () => setTimeout(() => app.quit(), 200),
            now: () => Date.now(),
            setTimer: (callback, ms) => setTimeout(callback, ms),
            clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
        });
        core.machine.onChange(state => this.broadcast(state));
        if (this.settings) {
            core.configure(this.settings);
        }
        return core;
    }

    protected broadcast(state: UpdateState): void {
        for (const client of this.clients) {
            try {
                client.onStateChanged(state);
            } catch (error) {
                console.warn('Forge updater: a view did not take the state', error);
            }
        }
    }
}
