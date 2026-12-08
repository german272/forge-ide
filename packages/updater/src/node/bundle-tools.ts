import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';

/** macOS tools around the downloaded bundle: unpack with `ditto`, verify with `codesign`. */

export class BundleToolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BundleToolError';
    }
}

function run(command: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
        execFile(command, [...args], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
            if (error) {
                const detail = String(stderr || error.message).trim().split('\n').slice(-3).join(' ');
                reject(new BundleToolError(`${path.basename(command)} failed: ${detail}`));
            } else {
                resolve({ stdout: String(stdout), stderr: String(stderr) });
            }
        });
    });
}

/**
 * Unpacks a zip made by electron-builder (`ditto -c -k --keepParent`) into `destDir` (created, must be empty)
 * and returns the one `.app` bundle in it.
 */
export async function unpackAppZip(zip: string, destDir: string): Promise<string> {
    await fs.mkdir(destDir, { recursive: true });
    await run('/usr/bin/ditto', ['-x', '-k', zip, destDir]);
    const apps = (await fs.readdir(destDir)).filter(name => name.endsWith('.app'));
    if (apps.length !== 1) {
        throw new BundleToolError(apps.length === 0 ? 'the update archive contains no .app bundle' : 'the update archive contains several .app bundles');
    }
    const app = path.join(destDir, apps[0]);
    if (!(await fs.lstat(app)).isDirectory()) {
        throw new BundleToolError('the .app in the update archive is not a folder');
    }
    return app;
}

/** `codesign --verify --deep --strict`: the bundle is intact (ad-hoc signatures included). */
export async function verifyCodeSignature(app: string): Promise<void> {
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
}

/** Version of a bundle from its Info.plist (`CFBundleShortVersionString`); undefined when unreadable. */
export async function bundleVersion(app: string): Promise<string | undefined> {
    try {
        const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]);
        return stdout.trim() || undefined;
    } catch {
        return undefined;
    }
}
