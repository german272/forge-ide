/**
 * Auto-update contract (stage 7). Electron main owns the updater (one per app, shared by all project views);
 * every project view connects over Theia's Electron IPC (`ElectronConnectionHandler` in main,
 * `ElectronIpcConnectionProvider` in the frontend) and shows the state (status bar item, notifications).
 *
 * Feed: GitHub Releases of the repository in `applications/electron/package.json` → `forge.updates.github`
 * (`"owner/name"`; empty = updates disabled). The release carries electron-builder's `latest-mac.yml`
 * (version, files with sha512 + size) and `Forge-IDE-<version>-mac-<arch>.zip`. The download is verified
 * (sha512, `codesign --verify`), unpacked next to the app and swapped in on restart.
 * FORGE_UPDATE_API_BASE (tests only) replaces `https://api.github.com`.
 *
 * Environment overrides for tests: `UPDATE_ENV` below.
 */

export const UPDATE_SERVICE_PATH = '/services/forge-update';

export type UpdateState =
    | { readonly kind: 'disabled'; readonly reason: string }
    | { readonly kind: 'idle'; readonly lastCheckedAt?: number }
    | { readonly kind: 'checking' }
    | { readonly kind: 'up-to-date'; readonly checkedAt: number; readonly currentVersion: string }
    | {
        readonly kind: 'available'; readonly version: string; readonly releaseNotes?: string; readonly sizeBytes?: number;
        /** The release page (GitHub `html_url`), for «Release Notes». */
        readonly releaseUrl?: string;
    }
    | { readonly kind: 'downloading'; readonly version: string; readonly receivedBytes: number; readonly totalBytes?: number }
    | {
        readonly kind: 'ready'; readonly version: string;
        /** Set when the downloaded update can't be installed by this app (e.g. a development build). */
        readonly installBlockedReason?: string;
        readonly releaseUrl?: string;
    }
    | { readonly kind: 'error'; readonly message: string };

export type UpdateStateKind = UpdateState['kind'];

/** Settings the frontend pushes to main (user preferences). */
export interface UpdateSettings {
    /** `forge.update.checkAutomatically`: check 30 s after start and every 4 hours. */
    readonly checkAutomatically: boolean;
}

export interface UpdateServer {
    getState(): Promise<UpdateState>;
    getCurrentVersion(): Promise<string>;
    /** Checks the feed; a user-initiated check also reports "up to date" and errors. */
    check(userInitiated: boolean): Promise<UpdateState>;
    download(): Promise<UpdateState>;
    /** Quits the app, swaps the bundle and starts the new version. */
    restartAndInstall(): Promise<void>;
    /** Applies the user preferences (each view sends them on connect and on change). */
    configure(settings: UpdateSettings): Promise<void>;
}

export interface UpdateClient {
    onStateChanged(state: UpdateState): void;
}

/** User preference: automatic checks. */
export const CHECK_AUTOMATICALLY_PREFERENCE = 'forge.update.checkAutomatically';

/** First automatic check after start, then the period (docs/stage7-design.md «Автообновление»). */
export const FIRST_CHECK_DELAY_MS = 30_000;
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** Environment variables read by the updater in Electron main. */
export namespace UPDATE_ENV {
    /** `owner/name`; overrides `forge.updates.github` of the app's package.json. */
    export const REPOSITORY = 'FORGE_UPDATE_REPOSITORY';
    /** Replaces `https://api.github.com` (a local fake GitHub API in tests; http allowed). */
    export const API_BASE = 'FORGE_UPDATE_API_BASE';
    /**
     * Tests only: absolute path of an `.app` bundle the update is installed into. Makes «Restart to Update»
     * work in a development build (`!app.isPackaged`), and replaces the running bundle in a packaged one.
     */
    export const TEST_TARGET_APP = 'FORGE_UPDATE_TEST_TARGET_APP';
    /** Tests only: `0` = the swap script doesn't `open -n` the new bundle after installing it. */
    export const TEST_RELAUNCH = 'FORGE_UPDATE_TEST_RELAUNCH';
}
