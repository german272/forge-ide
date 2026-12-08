/**
 * Early frontend (stage 7): the project views start loading while the backend is still starting.
 *
 * Theia forks the backend, waits until it listens (~350 ms: compile and evaluate an 11 MB bundle, initialize the
 * contributions) and only then builds the frontend URL (`index.html?port=<backend port>`), so the renderer's own
 * ~300 ms of parsing its 15 MB bundle comes after the backend start. Forge instead reserves a free port, passes it to
 * the backend (`--port`) and resolves the port at once: the frontend loads in parallel, and Electron main holds the
 * frontend's requests to that port (WebSocket handshake) until the backend reports it listens.
 *
 * FORGE_EARLY_FRONTEND=0 (or Theia's single-process `--no-cluster`) keeps Theia's sequential start. If the backend
 * can't use the reserved port, Forge relaunches once with the sequential start.
 */
export const EARLY_FRONTEND_ENV = 'FORGE_EARLY_FRONTEND';

export function isEarlyFrontendEnabled(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): boolean {
    return env[EARLY_FRONTEND_ENV] !== '0' && !argv.includes('--no-cluster') && !argv.some(arg => arg === '--port' || arg.startsWith('--port='));
}

/** Backend arguments with the reserved port. */
export function backendArgsWithPort(args: readonly string[], port: number): string[] {
    return [...args, `--port=${port}`];
}

/** Whether a request of the frontend goes to the backend on `port` (http or WebSocket to localhost). */
export function isBackendRequest(url: string, port: number): boolean {
    try {
        const parsed = new URL(url);
        return (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') && parsed.port === String(port);
    } catch {
        return false;
    }
}
