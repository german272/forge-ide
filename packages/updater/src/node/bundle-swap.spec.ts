import * as assert from 'assert';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BundleSwapPlan, planBundleSwap, renderSwapScript, shellQuote } from './bundle-swap.js';

describe('bundle swap', () => {

    describe('plan', () => {
        const input = {
            pid: 4242, targetApp: '/Applications/Forge IDE.app', newApp: '/Applications/.Forge IDE.update/app/Forge IDE.app',
            stagingDir: '/Applications/.Forge IDE.update', relaunch: true, logFile: '/Users/u/Library/Logs/Forge IDE/update.log'
        };

        it('moves the old bundle into staging, relaunches and cleans staging', () => {
            assert.deepStrictEqual(planBundleSwap(input), {
                pid: 4242,
                targetApp: '/Applications/Forge IDE.app',
                newApp: '/Applications/.Forge IDE.update/app/Forge IDE.app',
                backupApp: '/Applications/.Forge IDE.update/previous-Forge IDE.app',
                relaunch: ['/usr/bin/open', '-n', '/Applications/Forge IDE.app'],
                cleanup: ['/Applications/.Forge IDE.update'],
                waitTimeoutSeconds: 120,
                logFile: '/Users/u/Library/Logs/Forge IDE/update.log'
            });
            assert.strictEqual(planBundleSwap({ ...input, relaunch: false }).relaunch, undefined);
        });

        it('rejects unsafe paths', () => {
            assert.throws(() => planBundleSwap({ ...input, targetApp: 'Forge IDE.app' }), /absolute/);
            assert.throws(() => planBundleSwap({ ...input, targetApp: '/Applications/Forge IDE' }), /\.app/);
            assert.throws(() => planBundleSwap({ ...input, newApp: '/tmp/elsewhere/Forge IDE.app' }), /inside the staging/);
            assert.throws(() => planBundleSwap({ ...input, stagingDir: '/Applications/Forge IDE.app/Contents', newApp: '/Applications/Forge IDE.app/Contents/x/Forge IDE.app' }), /contain/);
            assert.throws(() => planBundleSwap({ ...input, stagingDir: '/', newApp: '/x/Forge IDE.app' }), /contain/);
            assert.throws(() => planBundleSwap({ ...input, pid: 0 }), /pid/);
        });

        it('quotes for the shell', () => {
            assert.strictEqual(shellQuote(`it's "a" $path`), `'it'\\''s "a" $path'`);
            const script = renderSwapScript(planBundleSwap({ ...input, targetApp: "/Apps/Bob's $(rm) IDE.app" }));
            assert.ok(script.includes(`TARGET='/Apps/Bob'\\''s $(rm) IDE.app'`));
            execFileSync('/bin/sh', ['-n', '-c', script]);
        });
    });

    describe('script on fake bundles', function () {
        this.timeout(20_000);

        let dir: string;
        let sleeper: ChildProcess | undefined;

        beforeEach(() => {
            dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forge-updater-swap-')));
        });

        afterEach(() => {
            sleeper?.kill('SIGKILL');
            sleeper = undefined;
            fs.rmSync(dir, { recursive: true, force: true });
        });

        function bundle(at: string, version: string): void {
            fs.mkdirSync(path.join(at, 'Contents'), { recursive: true });
            fs.writeFileSync(path.join(at, 'Contents', 'version'), version);
        }

        function layout(): { target: string; staging: string; newApp: string; marker: string; log: string } {
            const target = path.join(dir, 'Applications', 'Forge IDE.app');
            const staging = path.join(dir, 'Applications', '.Forge IDE.update');
            const newApp = path.join(staging, 'app', 'Forge IDE.app');
            bundle(target, 'old');
            bundle(newApp, 'new');
            execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Test;', path.join(newApp, 'Contents', 'version')]);
            return { target, staging, newApp, marker: path.join(dir, 'relaunched'), log: path.join(dir, 'logs', 'update.log') };
        }

        function runScript(plan: BundleSwapPlan): number {
            const script = path.join(dir, 'swap.sh');
            fs.mkdirSync(path.dirname(plan.logFile), { recursive: true });
            fs.writeFileSync(script, renderSwapScript(plan));
            try {
                execFileSync('/bin/sh', [script]);
                return 0;
            } catch (error) {
                return (error as { status?: number }).status ?? -1;
            }
        }

        function startSleeper(seconds: number): number {
            sleeper = spawn('/bin/sleep', [String(seconds)], { stdio: 'ignore' });
            assert.ok(sleeper.pid);
            return sleeper.pid;
        }

        it('waits for the process, swaps, strips quarantine, relaunches and cleans up', () => {
            const { target, staging, newApp, marker, log } = layout();
            const pid = startSleeper(0.6);
            const started = Date.now();
            const plan = { ...planBundleSwap({ pid, targetApp: target, newApp, stagingDir: staging, relaunch: true, logFile: log }), relaunch: ['/usr/bin/touch', marker] };
            assert.strictEqual(runScript(plan), 0, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'no log');
            assert.ok(Date.now() - started >= 400, 'waited for the process');
            assert.strictEqual(fs.readFileSync(path.join(target, 'Contents', 'version'), 'utf8'), 'new');
            const xattrs = execFileSync('/usr/bin/xattr', [path.join(target, 'Contents', 'version')], { encoding: 'utf8' });
            assert.ok(!xattrs.includes('com.apple.quarantine'), 'quarantine removed');
            assert.ok(fs.existsSync(marker), 'relaunched');
            assert.strictEqual(fs.existsSync(staging), false, 'staging (with the old bundle) removed');
            assert.match(fs.readFileSync(log, 'utf8'), /installed[\s\S]*done/);
        });

        it('installs into an empty location too', () => {
            const { target, staging, newApp, log } = layout();
            fs.rmSync(target, { recursive: true });
            const plan = planBundleSwap({ pid: startSleeper(0.1), targetApp: target, newApp, stagingDir: staging, relaunch: false, logFile: log });
            assert.strictEqual(runScript(plan), 0);
            assert.strictEqual(fs.readFileSync(path.join(target, 'Contents', 'version'), 'utf8'), 'new');
        });

        it('gives up without touching anything when the app does not quit', () => {
            const { target, staging, newApp, log } = layout();
            const plan = { ...planBundleSwap({ pid: startSleeper(30), targetApp: target, newApp, stagingDir: staging, relaunch: false, logFile: log }), waitTimeoutSeconds: 0.4 };
            assert.strictEqual(runScript(plan), 1);
            assert.strictEqual(fs.readFileSync(path.join(target, 'Contents', 'version'), 'utf8'), 'old');
            assert.ok(fs.existsSync(newApp));
            assert.match(fs.readFileSync(log, 'utf8'), /still running/);
        });

        it('keeps the old bundle when the new one is missing', () => {
            const { target, staging, newApp, log } = layout();
            fs.rmSync(newApp, { recursive: true });
            const plan = planBundleSwap({ pid: startSleeper(0.1), targetApp: target, newApp, stagingDir: staging, relaunch: false, logFile: log });
            assert.strictEqual(runScript(plan), 1);
            assert.strictEqual(fs.readFileSync(path.join(target, 'Contents', 'version'), 'utf8'), 'old');
        });

        it('restores the old bundle when moving the new one in fails', () => {
            const { target, staging, newApp, log } = layout();
            // A read-only folder around the new bundle: `mv "$NEW" "$TARGET"` fails, the old bundle is put back.
            const holder = path.dirname(newApp);
            fs.chmodSync(holder, 0o555);
            try {
                const plan = planBundleSwap({ pid: startSleeper(0.1), targetApp: target, newApp, stagingDir: staging, relaunch: false, logFile: log });
                assert.strictEqual(runScript(plan), 1);
                assert.strictEqual(fs.readFileSync(path.join(target, 'Contents', 'version'), 'utf8'), 'old');
                assert.match(fs.readFileSync(log, 'utf8'), /restoring/);
            } finally {
                fs.chmodSync(holder, 0o755);
            }
        });
    });
});
