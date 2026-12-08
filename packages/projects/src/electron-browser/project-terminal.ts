import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { FinishedAnyCommand, ForgeTerminalService } from '@forge/terminal/lib/browser/terminal-service-api';

export type TerminalCommandFinished = FinishedAnyCommand;

const KILL_DEDUPE_MS = 5_000;

/** Access to this view's terminals plus running clones, for the busy flag and closing. */
@injectable()
export class ProjectTerminals {

    @inject(ForgeTerminalService) @optional() protected readonly terminalService: ForgeTerminalService | undefined;

    protected runningClones = 0;
    protected readonly recentKills = new Map<string, { readonly at: number; readonly done: Promise<void> }>();
    protected readonly onDidChangeBusyEmitter = new Emitter<void>();
    readonly onDidChangeBusy: Event<void> = this.onDidChangeBusyEmitter.event;

    /** A terminal command or a clone runs in this view. */
    get busy(): boolean {
        return this.runningClones > 0 || !!this.terminalService?.hasRunningCommand;
    }

    get onDidChangeTerminals(): Event<void> {
        return this.terminalService?.onDidChange ?? Event.None;
    }

    get onDidFinishAnyCommand(): Event<TerminalCommandFinished> {
        return this.terminalService?.onDidFinishAnyCommand ?? Event.None;
    }

    cloneStarted(): void {
        this.runningClones++;
        this.onDidChangeBusyEmitter.fire();
    }

    cloneFinished(): void {
        this.runningClones = Math.max(0, this.runningClones - 1);
        this.onDidChangeBusyEmitter.fire();
    }

    flushState(): void {
        this.terminalService?.flushState();
    }

    async releaseWarm(): Promise<void> {
        await this.terminalService?.releaseWarm();
    }

    /** Stops every shell of the project (any view may do it: the terminal backend is shared). Repeated calls within a few seconds are merged. */
    killProject(root: string): Promise<void> {
        const recent = this.recentKills.get(root);
        if (recent && performance.now() - recent.at < KILL_DEDUPE_MS) {
            return recent.done;
        }
        const done = Promise.resolve(this.terminalService?.killProject(root));
        this.recentKills.set(root, { at: performance.now(), done });
        return done;
    }
}
