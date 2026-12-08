import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

/**
 * Client of the test-only driver extension (e2e/smoke/driver/forge-smoke-driver), which runs inside the
 * project's plugin host and executes commands with arguments for the test.
 */

export const DRIVER_PLUGINS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'driver');

interface DriverAnnouncement {
    readonly port: number;
    readonly pid: number;
    readonly startedAt: number;
}

interface DriverReply<T> {
    readonly ok: boolean;
    readonly result?: T;
    readonly error?: string;
}

export interface DriverExtension {
    readonly id: string;
    readonly version?: string;
    readonly isActive: boolean;
}

export class SmokeDriver {

    constructor(readonly port: number, readonly pid: number, protected readonly token: string) { }

    async call<T>(route: string, body: object = {}, timeoutMs = 120_000): Promise<T> {
        const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forge-smoke-token': this.token },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
        });
        const reply = await response.json() as DriverReply<T>;
        if (!reply.ok) {
            throw new Error(reply.error ?? `driver ${route} failed`);
        }
        return reply.result as T;
    }

    command<T>(command: string, args: readonly unknown[] = [], timeoutMs?: number): Promise<T> {
        return this.call<T>('/command', { command, args }, timeoutMs);
    }

    open(file: string): Promise<{ languageId: string }> {
        return this.call('/open', { path: file }, 60_000);
    }

    extensions(): Promise<DriverExtension[]> {
        return this.call('/extensions');
    }

    commands(): Promise<string[]> {
        return this.call('/commands');
    }

    /** True when the driver (i.e. the plugin host process it lives in) still answers with the same pid. */
    async alive(): Promise<boolean> {
        try {
            const { pid } = await this.call<{ pid: number }>('/ping', {}, 10_000);
            return pid === this.pid;
        } catch {
            return false;
        }
    }
}

/** Waits for the driver of a (new) plugin host to announce itself in `dir`. */
export async function waitForDriver(dir: string, token: string, timeoutMs = 180_000, notBefore = 0): Promise<SmokeDriver> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const announcements = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
            .filter(name => /^driver-\d+\.json$/.test(name))
            .map(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as DriverAnnouncement)
            .filter(announcement => announcement.startedAt >= notBefore)
            .sort((a, b) => b.startedAt - a.startedAt);
        for (const announcement of announcements) {
            const driver = new SmokeDriver(announcement.port, announcement.pid, token);
            if (await driver.alive()) {
                return driver;
            }
        }
        if (Date.now() > deadline) {
            throw new Error(`The smoke driver extension did not start within ${timeoutMs} ms (no plugin host?)`);
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
}
