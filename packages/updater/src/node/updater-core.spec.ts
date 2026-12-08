import * as assert from 'assert';
import { serializeLatestMacYml } from '../common/latest-mac-yml.js';
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, UpdateState } from '../common/update-protocol.js';
import type { BundleSwapPlan } from './bundle-swap.js';
import { HttpError } from './http-client.js';
import { UpdaterCore, UpdaterOperations, UpdaterOptions } from './updater-core.js';

const API = 'https://api.example';
const REPO = 'me/forge';
const RELEASE_URL = `${API}/repos/${REPO}/releases/latest`;
const YML_URL = 'https://dl.example/latest-mac.yml';
const ZIP_URL = 'https://dl.example/Forge-IDE-1.1.0-mac-arm64.zip';

interface Timer { readonly callback: () => void; readonly at: number }

/** Fake side effects with a manual clock. */
class FakeOps implements UpdaterOperations {
    clock = 1_000;
    timers = new Map<number, Timer>();
    nextTimer = 1;
    json: unknown = {
        tag_name: 'v1.1.0', html_url: 'https://github.com/me/forge/releases/tag/v1.1.0', body: 'Fixes',
        assets: [
            { name: 'latest-mac.yml', browser_download_url: YML_URL },
            { name: 'Forge-IDE-1.1.0-mac-arm64.zip', browser_download_url: ZIP_URL, size: 300 },
            { name: 'Forge-IDE-1.1.0-mac-arm64.dmg', browser_download_url: 'https://dl.example/x.dmg' }
        ]
    };
    jsonError: unknown;
    yml = serializeLatestMacYml({
        version: '1.1.0',
        files: [{ url: 'Forge-IDE-1.1.0-mac-arm64.zip', sha512: 'good', size: 300 }, { url: 'Forge-IDE-1.1.0-mac-arm64.dmg', sha512: 'd', size: 400 }]
    });
    verifyError: unknown;
    signatureError: unknown;
    version: string | undefined = '1.1.0';
    writable = true;
    calls: string[] = [];
    swaps: BundleSwapPlan[] = [];
    quits = 0;

    async fetchJson(url: string): Promise<unknown> {
        this.calls.push(`json ${url}`);
        if (this.jsonError) {
            throw this.jsonError;
        }
        return this.json;
    }
    async fetchText(url: string): Promise<string> {
        this.calls.push(`text ${url}`);
        return this.yml;
    }
    async download(url: string, dest: string, onProgress: (received: number, total: number | undefined) => void): Promise<void> {
        this.calls.push(`download ${url} → ${dest}`);
        for (const received of [0, 100, 200, 300]) {
            this.clock += 150;
            onProgress(received, 300);
        }
    }
    async verifyFile(file: string, expected: { sha512: string; size?: number }): Promise<void> {
        this.calls.push(`verify ${file} ${expected.sha512} ${expected.size}`);
        if (this.verifyError) {
            throw this.verifyError;
        }
    }
    async unpack(zip: string, dir: string): Promise<string> {
        this.calls.push(`unpack ${zip} → ${dir}`);
        return `${dir}/Forge IDE.app`;
    }
    async verifySignature(app: string): Promise<void> {
        this.calls.push(`codesign ${app}`);
        if (this.signatureError) {
            throw this.signatureError;
        }
    }
    async bundleVersion(): Promise<string | undefined> {
        return this.version;
    }
    async resetDir(dir: string): Promise<void> {
        this.calls.push(`reset ${dir}`);
    }
    async removeFile(file: string): Promise<void> {
        this.calls.push(`rm ${file}`);
    }
    async isWritableDir(): Promise<boolean> {
        return this.writable;
    }
    async startSwap(plan: BundleSwapPlan): Promise<void> {
        this.swaps.push(plan);
    }
    quit(): void {
        this.quits++;
    }
    now(): number {
        return this.clock;
    }
    setTimer(callback: () => void, ms: number): unknown {
        const id = this.nextTimer++;
        this.timers.set(id, { callback, at: this.clock + ms });
        return id;
    }
    clearTimer(handle: unknown): void {
        this.timers.delete(handle as number);
    }
    /** Advances the clock and fires due timers. */
    async advance(ms: number): Promise<void> {
        this.clock += ms;
        for (const [id, timer] of [...this.timers]) {
            if (timer.at <= this.clock) {
                this.timers.delete(id);
                timer.callback();
            }
        }
        await new Promise(resolve => setImmediate(resolve));
    }
}

const OPTIONS: UpdaterOptions = {
    currentVersion: '1.0.0', arch: 'arm64', repository: REPO, apiBase: API,
    installTarget: '/Applications/Forge IDE.app', stagingDir: '/Applications/.Forge IDE.update',
    logFile: '/logs/update.log', pid: 777, relaunch: true
};

function setup(options: Partial<UpdaterOptions> = {}): { core: UpdaterCore; ops: FakeOps; states: UpdateState[] } {
    const ops = new FakeOps();
    const core = new UpdaterCore({ ...OPTIONS, ...options }, ops);
    const states: UpdateState[] = [];
    core.machine.onChange(state => states.push(state));
    return { core, ops, states };
}

describe('updater core', () => {

    it('is disabled with the reason and never checks', async () => {
        const { core, ops } = setup({ repository: undefined, disabledReason: 'not configured' });
        assert.deepStrictEqual(await core.check(true), { kind: 'disabled', reason: 'not configured' });
        core.start();
        await ops.advance(FIRST_CHECK_DELAY_MS * 2);
        assert.deepStrictEqual(ops.calls, []);
        assert.strictEqual(ops.timers.size, 0);
    });

    it('finds a newer version and picks the zip of the arch', async () => {
        const { core, ops } = setup();
        const state = await core.check(true);
        assert.deepStrictEqual(state, {
            kind: 'available', version: '1.1.0', releaseNotes: 'Fixes', sizeBytes: 300, releaseUrl: 'https://github.com/me/forge/releases/tag/v1.1.0'
        });
        assert.deepStrictEqual(ops.calls, [`json ${RELEASE_URL}`, `text ${YML_URL}`]);
    });

    it('reports up to date for the same or an older version', async () => {
        const { core } = setup({ currentVersion: '1.1.0' });
        const state = await core.check(true);
        assert.strictEqual(state.kind, 'up-to-date');
        assert.strictEqual(state.kind === 'up-to-date' && state.currentVersion, '1.1.0');
        const older = setup({ currentVersion: '2.0.0' });
        assert.strictEqual((await older.core.check(false)).kind, 'up-to-date');
    });

    it('turns feed problems into readable errors', async () => {
        const cases: Array<[(ops: FakeOps) => void, RegExp]> = [
            [ops => { ops.jsonError = new HttpError(404, RELEASE_URL); }, /no published release found in me\/forge/],
            [ops => { ops.jsonError = new HttpError(403, RELEASE_URL); }, /rate limit/],
            [ops => { ops.jsonError = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }); }, /can't reach the update server/],
            [ops => { ops.json = { tag_name: 'v1', assets: [] }; }, /has no latest-mac.yml/],
            [ops => { ops.yml = 'garbage'; }, /latest-mac.yml/],
            [ops => { ops.yml = serializeLatestMacYml({ version: '1.1.0', files: [{ url: 'Forge-IDE-1.1.0-mac-x64.zip', sha512: 'x' }] }); }, /no build for this Mac \(arm64\)/],
            [ops => { ops.yml = serializeLatestMacYml({ version: '1.1.0', files: [{ url: 'Forge-IDE-1.1.0-mac-arm64-missing.zip', sha512: 'x' }] }); }, /not attached/]
        ];
        for (const [arrange, expected] of cases) {
            const { core, ops } = setup();
            arrange(ops);
            const state = await core.check(true);
            assert.strictEqual(state.kind, 'error');
            assert.match(state.kind === 'error' ? state.message : '', expected);
            // An error allows a new check.
            assert.strictEqual(core.machine.state.kind, 'error');
        }
    });

    it('shares one check between concurrent callers', async () => {
        const { core, ops } = setup();
        const [a, b] = await Promise.all([core.check(true), core.check(false)]);
        assert.strictEqual(a, b);
        assert.strictEqual(ops.calls.filter(call => call.startsWith('json')).length, 1);
    });

    it('downloads with throttled progress, verifies, unpacks, checks the signature → ready', async () => {
        const { core, ops, states } = setup();
        await core.check(true);
        const first = await core.download();
        assert.deepStrictEqual(first, { kind: 'downloading', version: '1.1.0', receivedBytes: 0, totalBytes: 300 });
        const done = await core.downloadDone;
        assert.deepStrictEqual(done, { kind: 'ready', version: '1.1.0', releaseUrl: 'https://github.com/me/forge/releases/tag/v1.1.0' });
        const staging = '/Applications/.Forge IDE.update';
        assert.deepStrictEqual(ops.calls.slice(2), [
            `reset ${staging}`,
            `download ${ZIP_URL} → ${staging}/Forge-IDE-1.1.0-mac-arm64.zip`,
            `verify ${staging}/Forge-IDE-1.1.0-mac-arm64.zip good 300`,
            `unpack ${staging}/Forge-IDE-1.1.0-mac-arm64.zip → ${staging}/app`,
            `rm ${staging}/Forge-IDE-1.1.0-mac-arm64.zip`,
            `codesign ${staging}/app/Forge IDE.app`
        ]);
        const progress = states.filter(state => state.kind === 'downloading').map(state => state.kind === 'downloading' ? state.receivedBytes : -1);
        assert.deepStrictEqual(progress, [0, 0, 200, 300], 'first, then at most every 200 ms, and the last');
        // A second download / check while ready only reports the state.
        assert.strictEqual((await core.download()).kind, 'ready');
        assert.strictEqual((await core.check(true)).kind, 'ready');
    });

    it('fails the download on a checksum mismatch, a bad signature or a wrong bundle version', async () => {
        const cases: Array<[(ops: FakeOps) => void, RegExp]> = [
            [ops => { ops.verifyError = new Error('SHA-512 checksum mismatch'); }, /Verification of Forge IDE 1.1.0 failed: SHA-512 checksum mismatch/],
            [ops => { ops.signatureError = new Error('codesign failed: a sealed resource is missing'); }, /Verification .* codesign failed/],
            [ops => { ops.version = '0.9.0'; }, /contains version 0.9.0, expected 1.1.0/]
        ];
        for (const [arrange, expected] of cases) {
            const { core, ops } = setup();
            arrange(ops);
            await core.check(true);
            await core.download();
            const state = await core.downloadDone;
            assert.strictEqual(state?.kind, 'error');
            assert.match(state?.kind === 'error' ? state.message : '', expected);
            assert.strictEqual(ops.calls[ops.calls.length - 1], 'reset /Applications/.Forge IDE.update', 'staging cleaned');
            // A new check is possible after the error.
            assert.strictEqual((await core.check(true)).kind, 'available');
        }
    });

    it('refuses to download without an available update', async () => {
        const { core } = setup();
        await assert.rejects(core.download(), /check for updates first/);
    });

    it('marks a ready update as not installable when blocked or the folder is read-only', async () => {
        const dev = setup({ installTarget: undefined, installBlockedReason: 'This is a development build' });
        await dev.core.check(true);
        await dev.core.download();
        const devState = await dev.core.downloadDone;
        assert.strictEqual(devState?.kind === 'ready' && devState.installBlockedReason, 'This is a development build');
        await assert.rejects(dev.core.restartAndInstall(), /development build/);
        assert.strictEqual(dev.ops.quits, 0);

        const readOnly = setup();
        readOnly.ops.writable = false;
        await readOnly.core.check(true);
        await readOnly.core.download();
        const state = await readOnly.core.downloadDone;
        assert.match(state?.kind === 'ready' ? state.installBlockedReason ?? '' : '', /\/Applications is not writable/);
    });

    it('restartAndInstall starts the swap with the plan and quits', async () => {
        const { core, ops } = setup();
        await assert.rejects(core.restartAndInstall(), /No downloaded update/);
        await core.check(true);
        await core.download();
        await core.downloadDone;
        await core.restartAndInstall();
        assert.strictEqual(ops.quits, 1);
        assert.deepStrictEqual(ops.swaps, [{
            pid: 777,
            targetApp: '/Applications/Forge IDE.app',
            newApp: '/Applications/.Forge IDE.update/app/Forge IDE.app',
            backupApp: '/Applications/.Forge IDE.update/previous-Forge IDE.app',
            relaunch: ['/usr/bin/open', '-n', '/Applications/Forge IDE.app'],
            cleanup: ['/Applications/.Forge IDE.update'],
            waitTimeoutSeconds: 120,
            logFile: '/logs/update.log'
        }]);
    });

    it('checks automatically 30 s after start and then every 4 hours, unless turned off', async () => {
        const { core, ops } = setup({ currentVersion: '1.1.0' });
        core.start();
        await ops.advance(FIRST_CHECK_DELAY_MS - 1);
        assert.strictEqual(ops.calls.length, 0, 'not during startup');
        await ops.advance(1);
        assert.strictEqual(ops.calls.filter(call => call.startsWith('json')).length, 1);
        await ops.advance(CHECK_INTERVAL_MS - 1);
        assert.strictEqual(ops.calls.filter(call => call.startsWith('json')).length, 1);
        await ops.advance(1);
        assert.strictEqual(ops.calls.filter(call => call.startsWith('json')).length, 2);

        core.configure({ checkAutomatically: false });
        assert.strictEqual(ops.timers.size, 0);
        await ops.advance(CHECK_INTERVAL_MS * 3);
        assert.strictEqual(ops.calls.filter(call => call.startsWith('json')).length, 2);

        core.configure({ checkAutomatically: true });
        assert.strictEqual(ops.timers.size, 1);
        core.configure({ checkAutomatically: true });
        assert.strictEqual(ops.timers.size, 1, 'configure twice keeps one timer');
        core.dispose();
        assert.strictEqual(ops.timers.size, 0);
    });

    it('turned off before the first check: no check at all', async () => {
        const { core, ops } = setup();
        core.start();
        core.configure({ checkAutomatically: false });
        await ops.advance(FIRST_CHECK_DELAY_MS * 10);
        assert.deepStrictEqual(ops.calls, []);
    });
});
