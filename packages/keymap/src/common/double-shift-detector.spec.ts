import * as assert from 'assert';
import { DOUBLE_SHIFT_INTERVAL_MS, DoubleShiftDetector } from './double-shift-detector.js';

type Step = readonly ['down' | 'up', string, number] | readonly ['pointer', number] | readonly ['blur', number];

/** Feeds the steps and returns the times at which a double Shift was detected. */
function run(steps: readonly Step[], detector = new DoubleShiftDetector()): number[] {
    const fired: number[] = [];
    for (const step of steps) {
        if (step[0] === 'pointer') {
            detector.interrupt();
        } else if (step[0] === 'blur') {
            detector.reset();
        } else if (step[0] === 'down') {
            detector.keyDown({ key: step[1], timeStamp: step[2] });
        } else if (detector.keyUp({ key: step[1], timeStamp: step[2] })) {
            fired.push(step[2]);
        }
    }
    return fired;
}

function tap(at: number, key = 'Shift', hold = 40): Step[] {
    return [['down', key, at], ['up', key, at + hold]];
}

describe('DoubleShiftDetector', () => {

    it('uses a 300 ms window', () => {
        assert.strictEqual(DOUBLE_SHIFT_INTERVAL_MS, 300);
    });

    it('fires on two quick Shift taps', () => {
        assert.deepStrictEqual(run([...tap(0), ...tap(100)]), [140]);
    });

    it('measures from key-up to key-up, inclusive at the limit', () => {
        // First key-up at 40, second at 340: exactly 300 ms.
        assert.deepStrictEqual(run([...tap(0), ...tap(300)]), [340]);
        assert.deepStrictEqual(run([...tap(0), ...tap(301)]), []);
    });

    it('does not fire for slow taps but a slow tap can start a new double Shift', () => {
        assert.deepStrictEqual(run([...tap(0), ...tap(1000), ...tap(1200)]), [1240]);
    });

    it('does not fire while typing Shift+letter', () => {
        assert.deepStrictEqual(run([
            ['down', 'Shift', 0], ['down', 'A', 20], ['up', 'A', 40], ['up', 'Shift', 60],
            ['down', 'Shift', 100], ['down', 'B', 120], ['up', 'B', 140], ['up', 'Shift', 160]
        ]), []);
    });

    it('does not count a Shift+letter press as the first tap', () => {
        assert.deepStrictEqual(run([
            ['down', 'Shift', 0], ['down', 'A', 20], ['up', 'Shift', 40], ['up', 'A', 50],
            ...tap(100)
        ]), []);
    });

    it('is cancelled by any other key between the taps, modifiers included', () => {
        assert.deepStrictEqual(run([...tap(0), ['down', 'a', 60], ['up', 'a', 70], ...tap(100)]), []);
        assert.deepStrictEqual(run([...tap(0), ['down', 'Control', 60], ['up', 'Control', 70], ...tap(100)]), []);
    });

    it('ignores key-ups of other keys between the taps', () => {
        // A letter pressed before the first tap and released after it.
        assert.deepStrictEqual(run([['down', 'a', 0], ['up', 'a', 5], ...tap(10), ['up', 'x', 60], ...tap(100)]), [140]);
    });

    it('treats auto-repeat while holding Shift as one press', () => {
        assert.deepStrictEqual(run([
            ['down', 'Shift', 0], ['down', 'Shift', 30], ['down', 'Shift', 60], ['up', 'Shift', 80],
            ...tap(150)
        ]), [190]);
    });

    it('does not treat pressing both Shift keys at once as a double Shift', () => {
        assert.deepStrictEqual(run([['down', 'Shift', 0], ['down', 'Shift', 10], ['up', 'Shift', 50], ['up', 'Shift', 60]]), []);
    });

    it('fires once for three quick taps and needs two new taps afterwards', () => {
        assert.deepStrictEqual(run([...tap(0), ...tap(100), ...tap(200)]), [140]);
        assert.deepStrictEqual(run([...tap(0), ...tap(100), ...tap(200), ...tap(300)]), [140, 340]);
    });

    it('is cancelled by a mouse click (Shift+click selection)', () => {
        assert.deepStrictEqual(run([['down', 'Shift', 0], ['pointer', 20], ['up', 'Shift', 40], ...tap(100)]), []);
        assert.deepStrictEqual(run([...tap(0), ['pointer', 60], ...tap(100)]), []);
    });

    it('starts over after the window loses focus', () => {
        assert.deepStrictEqual(run([...tap(0), ['blur', 50], ...tap(100)]), []);
        // Shift released while the window was blurred: the next taps still work.
        assert.deepStrictEqual(run([['down', 'Shift', 0], ['blur', 10], ...tap(500), ...tap(600)]), [640]);
    });

    it('ignores IME composition', () => {
        const detector = new DoubleShiftDetector();
        detector.keyDown({ key: 'Shift', timeStamp: 0 });
        assert.strictEqual(detector.keyUp({ key: 'Shift', timeStamp: 40 }), false);
        detector.keyDown({ key: 'Shift', timeStamp: 100, isComposing: true });
        assert.strictEqual(detector.keyUp({ key: 'Shift', timeStamp: 140 }), false);
    });

    it('does not fire when time goes backwards', () => {
        assert.deepStrictEqual(run([...tap(1000), ...tap(500)]), []);
    });

    it('honours a custom interval', () => {
        assert.deepStrictEqual(run([...tap(0), ...tap(400)], new DoubleShiftDetector(500)), [440]);
    });
});
