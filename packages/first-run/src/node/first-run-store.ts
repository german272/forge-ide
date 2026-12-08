import { promises as fs } from 'fs';
import * as path from 'path';
import { FirstRunChoice } from '../common/first-run-protocol.js';
import { normalizeFirstRunChoice, parseFirstRunChoice } from '../common/first-run-options.js';

/**
 * The first-run marker `<FORGE_HOME>/first-run.json` and the claim on the dialog (stage 7). One instance per
 * backend; every project view (frontend connection) of the backend asks it. No Theia imports.
 *
 * Claim rules:
 * - the marker exists → nobody gets the dialog;
 * - otherwise the first `claim(owner)` wins, synchronously, so concurrent views cannot both win;
 * - if the winner's view goes away before `complete()` (window closed, view reloaded), `release(owner)` lets
 *   the next view that asks show the dialog instead.
 */
export class FirstRunStore {

    protected owner: object | undefined;
    protected completed = false;

    constructor(readonly markerPath: string, protected readonly now: () => number = Date.now) { }

    async claim(owner: object): Promise<boolean> {
        if (this.completed || this.owner !== undefined) {
            return false;
        }
        // Taken before the first await: a second view asking meanwhile loses.
        this.owner = owner;
        if (await this.markerExists()) {
            this.completed = true;
            return false;
        }
        return true;
    }

    /** The owner's view is gone: give the dialog to the next view that asks (unless already completed). */
    release(owner: object): void {
        if (this.owner === owner) {
            this.owner = undefined;
        }
    }

    isClaimedBy(owner: object): boolean {
        return this.owner === owner && !this.completed;
    }

    /** Writes the marker atomically (temp file + rename) and ends the first run for every view. */
    async complete(choice: Partial<FirstRunChoice> | undefined): Promise<FirstRunChoice> {
        const normalized = normalizeFirstRunChoice(choice, this.now());
        await fs.mkdir(path.dirname(this.markerPath), { recursive: true });
        const temp = `${this.markerPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
            await fs.writeFile(temp, `${JSON.stringify(normalized, undefined, 2)}\n`, 'utf8');
            await fs.rename(temp, this.markerPath);
        } catch (error) {
            await fs.rm(temp, { force: true });
            throw error;
        }
        this.completed = true;
        return normalized;
    }

    async getChoice(): Promise<FirstRunChoice | undefined> {
        try {
            return parseFirstRunChoice(await fs.readFile(this.markerPath, 'utf8'));
        } catch {
            return undefined;
        }
    }

    protected async markerExists(): Promise<boolean> {
        try {
            await fs.access(this.markerPath);
            return true;
        } catch {
            return false;
        }
    }
}
