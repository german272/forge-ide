import * as assert from 'assert';
import { FetchScheduler } from './fetch-scheduler.js';

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('git fetch scheduler', () => {

    it('runs first after the first delay, then every interval; 0 turns it off', async () => {
        const runs: string[] = [];
        const scheduler = new FetchScheduler(async repo => {
            runs.push(repo);
        }, { firstDelayMs: 10, minuteMs: 15 });
        scheduler.setInterval(2); // 30 ms
        scheduler.add('/r');
        await delay(25);
        assert.deepStrictEqual(runs, ['/r']);
        await delay(40);
        assert.strictEqual(runs.length, 2);
        scheduler.setInterval(0);
        await delay(60);
        assert.strictEqual(runs.length, 2);
        assert.ok(scheduler.has('/r'));
        scheduler.setInterval(1);
        await delay(30);
        assert.ok(runs.length >= 3);
        scheduler.remove('/r');
        const count = runs.length;
        await delay(40);
        assert.strictEqual(runs.length, count);
        scheduler.dispose();
    });

    it('a failing run is logged and rescheduled', async () => {
        let runs = 0;
        const warn = console.warn;
        console.warn = () => undefined;
        const scheduler = new FetchScheduler(async () => {
            runs++;
            throw new Error('offline');
        }, { firstDelayMs: 5, minuteMs: 10 });
        scheduler.setInterval(1);
        scheduler.add('/r');
        await delay(50);
        console.warn = warn;
        scheduler.dispose();
        assert.ok(runs >= 2);
    });
});
