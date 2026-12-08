import { expect } from 'chai';
import { CrashLoopGuard } from './crash-loop-guard.js';

describe('CrashLoopGuard', () => {
    it('allows occasional automatic closes', () => {
        const guard = new CrashLoopGuard(3, 10_000);
        expect(guard.allow(0)).to.equal(true);
        expect(guard.allow(20_000)).to.equal(true);
        expect(guard.allow(40_000)).to.equal(true);
        expect(guard.allow(60_000)).to.equal(true);
        expect(guard.isTripped).to.equal(false);
    });

    it('trips when shells keep dying inside the window and stays tripped', () => {
        const guard = new CrashLoopGuard(3, 10_000);
        expect([0, 10, 20].map(time => guard.allow(time))).to.deep.equal([true, true, true]);
        expect(guard.allow(30)).to.equal(false);
        expect(guard.isTripped).to.equal(true);
        expect(guard.allow(60_000)).to.equal(false);
    });

    it('works again after a reset', () => {
        const guard = new CrashLoopGuard(1, 1_000);
        guard.allow(0);
        expect(guard.allow(1)).to.equal(false);
        guard.reset();
        expect(guard.allow(2)).to.equal(true);
    });
});
