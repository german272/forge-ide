import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { injectable } from '@theia/core/shared/inversify';
import { firstExisting, PluginToolPaths, PluginToolPathsServer } from '../../common/runtime/plugin-tool-defaults.js';

/**
 * ripgrep the app ships: `lib/backend/native/rg` next to the backend bundle (dev build and packaged app, copied
 * by Theia's bundler), else `@vscode/ripgrep` from node_modules (unbundled runs).
 */
export function bundledRipgrep(bundleDir: string, exists: (file: string) => boolean = fs.existsSync): string | undefined {
    let fromPackage: string | undefined;
    try {
        fromPackage = path.join(path.dirname(createRequire(path.join(bundleDir, 'index.js')).resolve('@vscode/ripgrep/package.json')), 'bin', 'rg');
    } catch {
        fromPackage = undefined;
    }
    return firstExisting([path.join(bundleDir, 'native', 'rg'), fromPackage], exists);
}

@injectable()
export class PluginToolPathsServerImpl implements PluginToolPathsServer {

    protected paths: PluginToolPaths | undefined;

    async getToolPaths(): Promise<PluginToolPaths> {
        if (!this.paths) {
            const ripgrep = bundledRipgrep(import.meta.dirname);
            this.paths = ripgrep ? { ripgrep } : {};
        }
        return this.paths;
    }
}
