import * as assert from 'assert';
import { MemoryReclaimScheduler, ReclaimTimers, snapshotLeavesGarbage } from './memory-reclaim.js';
import type { ProjectInfo, ProjectsSnapshot, ProjectState } from './projects-protocol.js';

class FakeTimers implements ReclaimTimers {
    time = 0;
    protected nextId = 1;
    protected readonly timers = new Map<number, { at: number; callback: () => void }>();

    setTimeout(callback: () => void, ms: number): unknown {
        const id = this.nextId++;
        this.timers.set(id, { at: this.time + ms, callback });
        return id;
    }

    clearTimeout(handle: unknown): void {
        this.timers.delete(handle as number);
    }

    now(): number {
        return this.time;
    }

    advance(ms: number): void {
        const end = this.time + ms;
        for (;;) {
            const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) {
                break;
            }
            this.timers.delete(due[0]);
            this.time = due[1].at;
            due[1].callback();
        }
        this.time = end;
    }
}

function project(id: string, state: ProjectState): ProjectInfo {
    return { id, name: id, root: `/p/${id}`, color: '--forge-project-1', state, lastActiveAt: 0, failed: false, busy: false, dirtyGit: false };
}

function snapshot(activeId: string, states: Record<string, ProjectState>): ProjectsSnapshot {
    return { projects: Object.entries(states).map(([id, state]) => project(id, state)), activeId, recent: [] };
}

describe('memory-reclaim', () => {

    describe('MemoryReclaimScheduler', () => {
        const options = { delayMs: 3000, minIntervalMs: 15_000 };

        it('runs once after the quiet delay, however many requests came in a row', () => {
            const timers = new FakeTimers();
            let runs = 0;
            const scheduler = new MemoryReclaimScheduler(() => runs++, timers, options);
            scheduler.request();
            timers.advance(1000);
            scheduler.request();
            timers.advance(2999);
            assert.strictEqual(runs, 0);
            timers.advance(1);
            assert.strictEqual(runs, 1);
            assert.strictEqual(scheduler.pending, false);
        });

        it('keeps GCs at least minIntervalMs apart', () => {
            const timers = new FakeTimers();
            const runAt: number[] = [];
            const scheduler = new MemoryReclaimScheduler(() => runAt.push(timers.now()), timers, options);
            scheduler.request();
            timers.advance(3000);
            scheduler.request();
            timers.advance(3000);
            assert.deepStrictEqual(runAt, [3000]);
            assert.strictEqual(scheduler.pending, true);
            timers.advance(20_000);
            assert.deepStrictEqual(runAt, [3000, 18_000]);
        });

        it('does nothing after dispose', () => {
            const timers = new FakeTimers();
            let runs = 0;
            const scheduler = new MemoryReclaimScheduler(() => runs++, timers, options);
            scheduler.request();
            scheduler.dispose();
            timers.advance(60_000);
            assert.strictEqual(runs, 0);
        });
    });

    describe('snapshotLeavesGarbage', () => {
        it('is true when another project became active', () => {
            assert.strictEqual(snapshotLeavesGarbage(snapshot('a', { a: 'active', b: 'warm' }), snapshot('b', { a: 'warm', b: 'active' })), true);
        });

        it('is true when a live project was hibernated or closed', () => {
            const before = snapshot('a', { a: 'active', b: 'warm', c: 'warm' });
            assert.strictEqual(snapshotLeavesGarbage(before, snapshot('a', { a: 'active', b: 'hibernated', c: 'warm' })), true);
            assert.strictEqual(snapshotLeavesGarbage(before, snapshot('a', { a: 'active', c: 'warm' })), true);
        });

        it('is false for the first snapshot, flags, new tabs and closing a hibernated project', () => {
            const before = snapshot('a', { a: 'active', b: 'hibernated' });
            assert.strictEqual(snapshotLeavesGarbage(undefined, before), false);
            assert.strictEqual(snapshotLeavesGarbage(before, before), false);
            assert.strictEqual(snapshotLeavesGarbage(before, snapshot('a', { a: 'active', b: 'hibernated', c: 'warm' })), false);
            assert.strictEqual(snapshotLeavesGarbage(before, snapshot('a', { a: 'active' })), false);
        });
    });
});
