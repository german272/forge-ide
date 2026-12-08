import * as assert from 'assert';
import { GitCommandQueue } from './command-queue.js';

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('git command queue', () => {

    it('serializes writes in FIFO order', async () => {
        const queue = new GitCommandQueue();
        const log: string[] = [];
        let running = 0;
        let maxRunning = 0;
        const write = (name: string, ms: number): Promise<void> => queue.write(async () => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            log.push(`start ${name}`);
            await delay(ms);
            log.push(`end ${name}`);
            running--;
        });
        await Promise.all([write('a', 30), write('b', 5), write('c', 1)]);
        assert.strictEqual(maxRunning, 1);
        assert.deepStrictEqual(log, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    });

    it('runs reads in parallel, at most 4, without waiting for writes', async () => {
        const queue = new GitCommandQueue();
        let running = 0;
        let maxRunning = 0;
        const read = (): Promise<void> => queue.read(async () => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            await delay(20);
            running--;
        });
        let writeDone = false;
        const write = queue.write(async () => {
            await delay(100);
            writeDone = true;
        });
        const started = Date.now();
        await Promise.all(Array.from({ length: 8 }, read));
        assert.strictEqual(maxRunning, 4);
        assert.ok(!writeDone, 'reads finished before the long write');
        assert.ok(Date.now() - started < 90);
        await write;
    });

    it('reports status-blocking writes and fires when they are done', async () => {
        const queue = new GitCommandQueue();
        let fired = 0;
        queue.onBlockingWritesDone.on(() => fired++);
        const blocking = queue.write(async () => {
            assert.ok(queue.statusBlocked);
            await delay(5);
        });
        const fetch = queue.write(async () => {
            assert.ok(!queue.statusBlocked);
        }, { blocksStatus: false });
        await Promise.all([blocking, fetch]);
        assert.strictEqual(fired, 1);
        await assert.rejects(queue.write(async () => { throw new Error('boom'); }), /boom/);
        assert.ok(!queue.statusBlocked);
    });
});
