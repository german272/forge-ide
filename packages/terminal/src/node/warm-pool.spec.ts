import * as assert from 'assert';
import { WarmPool, WarmPoolHost, WarmPoolOptions } from './warm-pool.js';

interface FakeShell {
    readonly id: number;
    readonly root: string;
    ready: boolean;
    killed: boolean;
}

class FakeTimers {
    protected now = 0;
    protected readonly pending: Array<{ at: number; callback: () => void; cancelled: boolean }> = [];

    readonly setTimer = (callback: () => void, ms: number) => {
        const timer = { at: this.now + ms, callback, cancelled: false };
        this.pending.push(timer);
        return () => { timer.cancelled = true; };
    };

    /** Advances the clock and runs due timers (and the promise callbacks they cause). */
    async advance(ms: number): Promise<void> {
        const until = this.now + ms;
        for (;;) {
            this.pending.sort((a, b) => a.at - b.at);
            const next = this.pending.find(timer => !timer.cancelled && timer.at <= until);
            if (!next) {
                break;
            }
            this.pending.splice(this.pending.indexOf(next), 1);
            this.now = next.at;
            next.callback();
            await new Promise(resolve => setImmediate(resolve));
        }
        this.now = until;
    }
}

function setup(spawnResult: (root: string) => FakeShell | undefined = root => ({ id: 0, root, ready: false, killed: false })) {
    const timers = new FakeTimers();
    const spawned: FakeShell[] = [];
    let nextId = 1;
    const host: WarmPoolHost<FakeShell> = {
        spawn: async root => {
            const shell = spawnResult(root);
            if (shell) {
                const created = { ...shell, id: nextId++ };
                spawned.push(created);
                return created;
            }
            return undefined;
        },
        kill: shell => { shell.killed = true; },
        isReady: shell => shell.ready
    };
    const options: WarmPoolOptions = { firstDelay: 0, refillDelay: 1000, maxFailures: 3, setTimer: timers.setTimer };
    const pool = new WarmPool(host, options);
    return { pool, timers, spawned };
}

describe('terminal warm pool', () => {

    it('keeps one shell for the active root plus a reserve, spawned one at a time', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        await timers.advance(0);
        assert.strictEqual(spawned.length, 1);
        await timers.advance(999);
        assert.strictEqual(spawned.length, 1);
        await timers.advance(1);
        assert.strictEqual(spawned.length, 2);
        await timers.advance(10_000);
        assert.strictEqual(spawned.length, 2);
        assert.deepStrictEqual([...pool.sizes()], [['/a', 2]]);
    });

    it('moves the reserve to the newly active root', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        await timers.advance(5000);
        spawned[0].ready = true;
        pool.warm('/b');
        // The not-ready reserve of /a is killed, the ready shell stays.
        assert.strictEqual(spawned[1].killed, true);
        assert.strictEqual(spawned[0].killed, false);
        await timers.advance(5000);
        assert.deepStrictEqual([...pool.sizes()], [['/a', 1], ['/b', 2]]);
        assert.strictEqual(pool.activeRoot, '/b');
    });

    it('hands out a ready shell first and refills after a delay', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        await timers.advance(5000);
        spawned[1].ready = true;
        assert.strictEqual(pool.take('/a'), spawned[1]);
        assert.strictEqual(pool.take('/a'), spawned[0]);
        assert.strictEqual(pool.take('/a'), undefined);
        assert.strictEqual(pool.take('/elsewhere'), undefined);
        await timers.advance(999);
        assert.strictEqual(spawned.length, 2);
        await timers.advance(1001);
        assert.strictEqual(spawned.length, 4);
    });

    it('releases a root and kills its idle shells', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        await timers.advance(5000);
        pool.release('/a');
        assert.ok(spawned.every(shell => shell.killed));
        await timers.advance(5000);
        assert.strictEqual(spawned.length, 2);
        assert.deepStrictEqual([...pool.sizes()], []);
    });

    it('kills a shell that finished starting after its root was released', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        pool.release('/a');
        await timers.advance(0);
        assert.strictEqual(spawned.length, 0);
        pool.warm('/b');
        const timersDone = timers.advance(0);
        pool.release('/b');
        await timersDone;
        assert.ok(spawned.every(shell => shell.killed));
    });

    it('replaces shells that exit and stops after repeated failures', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        await timers.advance(5000);
        for (let round = 0; round < 3; round++) {
            const victim = spawned.find(shell => pool.has(shell));
            assert.ok(victim);
            pool.onExit(victim, false);
            assert.strictEqual(pool.has(victim), false);
            await timers.advance(1000);
        }
        // Three failures in a row: no more spawns.
        const count = spawned.length;
        pool.onExit(spawned.find(shell => pool.has(shell))!, false);
        await timers.advance(10_000);
        assert.strictEqual(spawned.length, count);
        // Warming again resets the failure count.
        pool.warm('/a');
        await timers.advance(10_000);
        assert.strictEqual(spawned.length, count + 2);
    });

    it('counts spawn failures', async () => {
        const { pool, timers, spawned } = setup(() => undefined);
        pool.warm('/a');
        await timers.advance(60_000);
        assert.strictEqual(spawned.length, 0);
        assert.deepStrictEqual([...pool.sizes()], [['/a', 0]]);
    });

    it('kills everything on dispose', async () => {
        const { pool, timers, spawned } = setup();
        pool.warm('/a');
        pool.warm('/b');
        await timers.advance(5000);
        pool.dispose();
        assert.ok(spawned.length >= 3 && spawned.every(shell => shell.killed));
        pool.warm('/c');
        await timers.advance(5000);
        assert.ok(spawned.every(shell => shell.killed));
    });
});
