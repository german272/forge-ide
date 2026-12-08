import * as path from 'path';
import { LatestMacInfo, parseLatestMacYml, UpdateFileInfo } from '../common/latest-mac-yml.js';
import { isNewerVersion } from '../common/semver.js';
import { findReleaseAsset, GitHubRelease, LATEST_MAC_YML, latestReleaseUrl, parseGitHubRelease, selectUpdateFile } from '../common/update-asset.js';
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, UpdateSettings, UpdateState } from '../common/update-protocol.js';
import { canCheck, UpdateStateMachine } from '../common/update-state-machine.js';
import type { BundleSwapPlan } from './bundle-swap.js';
import { planBundleSwap } from './bundle-swap.js';
import { HttpError } from './http-client.js';

/** What the updater knows about the running app (resolved by the Electron adapter). */
export interface UpdaterOptions {
    readonly currentVersion: string;
    readonly arch: string;
    /** `owner/name`; undefined together with `disabledReason`. */
    readonly repository?: string;
    readonly apiBase: string;
    readonly disabledReason?: string;
    /** The bundle an update replaces. */
    readonly installTarget?: string;
    /** Why an update can't be installed (it is still downloaded and verified). */
    readonly installBlockedReason?: string;
    /** The download and the unpacked bundle; replaced by each download. */
    readonly stagingDir: string;
    /** The swap script's log (`~/Library/Logs/Forge IDE/update.log`). */
    readonly logFile: string;
    readonly pid: number;
    /** `open -n` the new bundle after the swap. */
    readonly relaunch: boolean;
}

/** Side effects, injected so the flow is unit-testable. */
export interface UpdaterOperations {
    fetchJson(url: string): Promise<unknown>;
    fetchText(url: string): Promise<string>;
    download(url: string, dest: string, onProgress: (receivedBytes: number, totalBytes: number | undefined) => void): Promise<void>;
    verifyFile(file: string, expected: { readonly sha512: string; readonly size?: number }): Promise<void>;
    /** Unpacks the zip into `dir` and returns the `.app` in it. */
    unpack(zip: string, dir: string): Promise<string>;
    verifySignature(app: string): Promise<void>;
    bundleVersion(app: string): Promise<string | undefined>;
    /** Removes and recreates a folder. */
    resetDir(dir: string): Promise<void>;
    removeFile(file: string): Promise<void>;
    isWritableDir(dir: string): Promise<boolean>;
    startSwap(plan: BundleSwapPlan): Promise<void>;
    quit(): void;
    now(): number;
    setTimer(callback: () => void, ms: number): unknown;
    clearTimer(handle: unknown): void;
}

interface PendingUpdate {
    readonly version: string;
    readonly file: UpdateFileInfo;
    readonly downloadUrl: string;
    readonly releaseUrl?: string;
}

interface DownloadedUpdate {
    readonly version: string;
    readonly app: string;
}

/** Progress states are sent at most this often (plus the first and the last). */
export const PROGRESS_INTERVAL_MS = 200;

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The updater (one per app, in Electron main): checks the GitHub feed, downloads and verifies the zip, unpacks
 * it next to the app and starts the bundle swap. Electron-free: the adapter passes options and operations.
 */
export class UpdaterCore {

    readonly machine: UpdateStateMachine;
    protected pending: PendingUpdate | undefined;
    protected downloaded: DownloadedUpdate | undefined;
    protected checking: Promise<UpdateState> | undefined;
    /** The running download (tests await it). */
    downloadDone: Promise<UpdateState> | undefined;

    protected automatic = true;
    protected started = false;
    protected startedAt = 0;
    protected firstAutomaticCheckDone = false;
    protected timer: unknown;

    constructor(readonly options: UpdaterOptions, protected readonly ops: UpdaterOperations) {
        this.machine = new UpdateStateMachine(options.disabledReason ? { kind: 'disabled', reason: options.disabledReason } : { kind: 'idle' });
    }

    get state(): UpdateState {
        return this.machine.state;
    }

    get isDisabled(): boolean {
        return this.state.kind === 'disabled';
    }

    // --- automatic checks ---

    /** App start: the first automatic check runs FIRST_CHECK_DELAY_MS later (never during startup). */
    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        this.startedAt = this.ops.now();
        this.schedule();
    }

    configure(settings: UpdateSettings): void {
        this.automatic = settings.checkAutomatically;
        this.schedule();
    }

    dispose(): void {
        this.cancelTimer();
        this.started = false;
    }

    protected cancelTimer(): void {
        if (this.timer !== undefined) {
            this.ops.clearTimer(this.timer);
            this.timer = undefined;
        }
    }

    protected schedule(): void {
        if (!this.started || this.isDisabled || !this.automatic) {
            this.cancelTimer();
            return;
        }
        if (this.timer !== undefined) {
            return;
        }
        const delay = this.firstAutomaticCheckDone ? CHECK_INTERVAL_MS : Math.max(0, this.startedAt + FIRST_CHECK_DELAY_MS - this.ops.now());
        this.timer = this.ops.setTimer(() => {
            this.timer = undefined;
            this.firstAutomaticCheckDone = true;
            this.check(false).catch(error => console.warn('Forge updater: automatic check failed', error)).finally(() => this.schedule());
        }, delay);
    }

    // --- check ---

    /** Checks the feed. While downloading / ready (or disabled) it only reports the current state. */
    check(_userInitiated: boolean): Promise<UpdateState> {
        if (this.checking) {
            return this.checking;
        }
        if (!canCheck(this.state)) {
            return Promise.resolve(this.state);
        }
        this.machine.set({ kind: 'checking' });
        this.checking = this.doCheck().finally(() => {
            this.checking = undefined;
        });
        return this.checking;
    }

    protected async doCheck(): Promise<UpdateState> {
        const { repository, apiBase, currentVersion, arch } = this.options;
        try {
            const release = await this.fetchRelease(apiBase, repository!);
            const ymlAsset = findReleaseAsset(release, LATEST_MAC_YML);
            if (!ymlAsset) {
                throw new Error(`The latest release (${release.tagName}) has no ${LATEST_MAC_YML}.`);
            }
            const info: LatestMacInfo = parseLatestMacYml(await this.ops.fetchText(ymlAsset.browserDownloadUrl));
            if (!isNewerVersion(info.version, currentVersion)) {
                this.pending = undefined;
                this.machine.set({ kind: 'up-to-date', checkedAt: this.ops.now(), currentVersion });
                return this.state;
            }
            const file = selectUpdateFile(info.files, arch);
            if (!file) {
                throw new Error(`Forge IDE ${info.version} has no build for this Mac (${arch}).`);
            }
            const asset = findReleaseAsset(release, file);
            if (!asset) {
                throw new Error(`The release ${release.tagName} lists ${file.url}, but the file is not attached to it.`);
            }
            this.pending = { version: info.version, file, downloadUrl: asset.browserDownloadUrl, ...(release.htmlUrl ? { releaseUrl: release.htmlUrl } : {}) };
            this.machine.set({
                kind: 'available',
                version: info.version,
                ...(release.body ? { releaseNotes: release.body } : {}),
                ...(file.size !== undefined ? { sizeBytes: file.size } : asset.size !== undefined ? { sizeBytes: asset.size } : {}),
                ...(release.htmlUrl ? { releaseUrl: release.htmlUrl } : {})
            });
            return this.state;
        } catch (error) {
            this.pending = undefined;
            this.machine.set({ kind: 'error', message: `Update check failed: ${this.describeCheckError(error)}` });
            return this.state;
        }
    }

    protected async fetchRelease(apiBase: string, repository: string): Promise<GitHubRelease> {
        return parseGitHubRelease(await this.ops.fetchJson(latestReleaseUrl(apiBase, repository)));
    }

    protected describeCheckError(error: unknown): string {
        if (error instanceof HttpError) {
            if (error.status === 404) {
                return `no published release found in ${this.options.repository}.`;
            }
            if (error.status === 403 || error.status === 429) {
                return 'GitHub API rate limit exceeded, try again later.';
            }
            return `GitHub answered HTTP ${error.status}.`;
        }
        const code = (error as { code?: unknown } | undefined)?.code;
        if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN') {
            return `can't reach the update server (${String(code)}).`;
        }
        return messageOf(error);
    }

    // --- download ---

    /**
     * Starts downloading the available update and returns at once (progress, `ready` and errors are pushed as
     * states); `downloadDone` settles when it is over. While downloading / ready it reports the current state.
     */
    download(): Promise<UpdateState> {
        if (this.state.kind === 'downloading' || this.state.kind === 'ready') {
            return Promise.resolve(this.state);
        }
        const pending = this.pending;
        if (this.state.kind !== 'available' || !pending) {
            return Promise.reject(new Error('There is no update to download: check for updates first.'));
        }
        this.machine.set({ kind: 'downloading', version: pending.version, receivedBytes: 0, ...(pending.file.size !== undefined ? { totalBytes: pending.file.size } : {}) });
        const started = this.state;
        this.downloadDone = this.doDownload(pending);
        return Promise.resolve(started);
    }

    protected async doDownload(pending: PendingUpdate): Promise<UpdateState> {
        const { stagingDir } = this.options;
        const zipName = path.basename(pending.file.url.split(/[?#]/)[0]) || 'update.zip';
        const zip = path.join(stagingDir, zipName);
        let lastProgressAt = 0;
        let step = 'Download';
        try {
            await this.ops.resetDir(stagingDir);
            await this.ops.download(pending.downloadUrl, zip, (receivedBytes, totalBytes) => {
                const now = this.ops.now();
                const total = totalBytes ?? pending.file.size;
                if (now - lastProgressAt < PROGRESS_INTERVAL_MS && receivedBytes !== total) {
                    return;
                }
                lastProgressAt = now;
                this.machine.set({ kind: 'downloading', version: pending.version, receivedBytes, ...(total !== undefined ? { totalBytes: total } : {}) });
            });
            step = 'Verification';
            await this.ops.verifyFile(zip, pending.file);
            const app = await this.ops.unpack(zip, path.join(stagingDir, 'app'));
            await this.ops.removeFile(zip);
            await this.ops.verifySignature(app);
            const bundleVersion = await this.ops.bundleVersion(app);
            // electron-builder may write the version without the pre-release part into CFBundleShortVersionString.
            if (bundleVersion !== undefined && bundleVersion !== pending.version && bundleVersion !== pending.version.split(/[-+]/)[0]) {
                throw new Error(`the archive contains version ${bundleVersion}, expected ${pending.version}`);
            }
            this.downloaded = { version: pending.version, app };
            const blocked = await this.installBlockedReason();
            this.machine.set({
                kind: 'ready', version: pending.version,
                ...(blocked ? { installBlockedReason: blocked } : {}),
                ...(pending.releaseUrl ? { releaseUrl: pending.releaseUrl } : {})
            });
        } catch (error) {
            this.downloaded = undefined;
            await this.ops.resetDir(stagingDir).catch(() => undefined);
            this.machine.set({ kind: 'error', message: `${step} of Forge IDE ${pending.version} failed: ${messageOf(error)}` });
        }
        return this.state;
    }

    protected async installBlockedReason(): Promise<string | undefined> {
        const { installTarget, installBlockedReason } = this.options;
        if (installBlockedReason) {
            return installBlockedReason;
        }
        if (!installTarget) {
            return 'There is no application bundle to install the update into.';
        }
        const parent = path.dirname(installTarget);
        if (!await this.ops.isWritableDir(parent)) {
            return `Forge IDE can't replace itself: ${parent} is not writable. Download the update from the release page instead.`;
        }
        return undefined;
    }

    // --- install ---

    /** Starts the detached swap script and quits the app; throws when the update can't be installed. */
    async restartAndInstall(): Promise<void> {
        const state = this.state;
        const downloaded = this.downloaded;
        if (state.kind !== 'ready' || !downloaded) {
            throw new Error('No downloaded update to install.');
        }
        if (state.installBlockedReason) {
            throw new Error(state.installBlockedReason);
        }
        const plan = planBundleSwap({
            pid: this.options.pid,
            targetApp: this.options.installTarget!,
            newApp: downloaded.app,
            stagingDir: this.options.stagingDir,
            relaunch: this.options.relaunch,
            logFile: this.options.logFile
        });
        try {
            await this.ops.startSwap(plan);
        } catch (error) {
            this.downloaded = undefined;
            this.machine.set({ kind: 'error', message: `Can't start the update: ${messageOf(error)}` });
            throw error;
        }
        this.dispose();
        this.ops.quit();
    }
}
