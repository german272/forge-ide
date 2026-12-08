/** Maximum time between the two Shift key-ups of a double Shift, as in JetBrains IDEs. */
export const DOUBLE_SHIFT_INTERVAL_MS = 300;

/** The part of a KeyboardEvent the detector needs; `timeStamp` in milliseconds. */
export interface DetectorKeyEvent {
    readonly key: string;
    readonly timeStamp: number;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
}

const SHIFT = 'Shift';

/**
 * Pure state machine for "Shift Shift": two clean Shift taps whose key-ups are at most
 * `intervalMs` apart. A tap is clean when no other key went down (and no mouse button was
 * pressed) between its key-down and key-up; any other key-down also cancels a pending first tap,
 * so typing Shift+letter never fires.
 */
export class DoubleShiftDetector {

    /** Shift is physically held (between its key-down and key-up). */
    protected shiftHeld = false;
    /** Nothing else happened since Shift went down. */
    protected cleanPress = false;
    /** Key-up time of the previous clean tap, if it may still be the first half of a double Shift. */
    protected firstTapAt: number | undefined;

    constructor(readonly intervalMs: number = DOUBLE_SHIFT_INTERVAL_MS) { }

    keyDown(event: DetectorKeyEvent): void {
        if (event.isComposing) {
            this.reset();
            return;
        }
        if (event.key === SHIFT) {
            if (!this.shiftHeld) {
                this.shiftHeld = true;
                this.cleanPress = true;
            }
            // Auto-repeat or the second Shift key while one is held: nothing changes.
            return;
        }
        this.interrupt();
    }

    /** Returns true when this key-up completes a double Shift. */
    keyUp(event: DetectorKeyEvent): boolean {
        if (event.key !== SHIFT) {
            return false;
        }
        const clean = this.shiftHeld && this.cleanPress;
        this.shiftHeld = false;
        this.cleanPress = false;
        if (!clean || event.isComposing) {
            this.firstTapAt = undefined;
            return false;
        }
        if (this.firstTapAt !== undefined) {
            const elapsed = event.timeStamp - this.firstTapAt;
            if (elapsed >= 0 && elapsed <= this.intervalMs) {
                this.firstTapAt = undefined;
                return true;
            }
        }
        this.firstTapAt = event.timeStamp;
        return false;
    }

    /** Something other than a key happened (e.g. a mouse button): the sequence is broken. */
    interrupt(): void {
        this.cleanPress = false;
        this.firstTapAt = undefined;
    }

    /** Forget everything, e.g. when the window loses focus and key-ups may be lost. */
    reset(): void {
        this.shiftHeld = false;
        this.interrupt();
    }
}
