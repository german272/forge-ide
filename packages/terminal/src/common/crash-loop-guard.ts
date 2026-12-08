/**
 * Stops the "a terminal exited → close it → the project needs one terminal → start a new one" chain
 * from spinning when shells die right after they start (a broken shell, a binary the OS refuses to
 * run). Without it the strip respawns shells as fast as they die and the window redraws non-stop.
 */
export class CrashLoopGuard {
    protected readonly recent: number[] = [];
    protected tripped = false;

    constructor(
        /** How many automatic closes are allowed inside one window. */
        readonly limit = 3,
        /** The window, in ms. */
        readonly windowMs = 10_000
    ) { }

    /**
     * Records an automatic close at `now` and says whether it may go ahead.
     * Once tripped, it stays tripped until {@link reset}: the user has to act.
     */
    allow(now: number): boolean {
        if (this.tripped) {
            return false;
        }
        while (this.recent.length > 0 && now - this.recent[0] > this.windowMs) {
            this.recent.shift();
        }
        this.recent.push(now);
        if (this.recent.length > this.limit) {
            this.tripped = true;
            return false;
        }
        return true;
    }

    get isTripped(): boolean {
        return this.tripped;
    }

    /** The user started a terminal by hand: give automatic closing another chance. */
    reset(): void {
        this.recent.length = 0;
        this.tripped = false;
    }
}
