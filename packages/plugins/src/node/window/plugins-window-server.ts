import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ArchiveExtractor } from '@theia/filesystem/lib/node/archive/archive-extractor';
import { PluginsWindowServer, vsixManifestFromPackageJson, VsixManifest } from '../../common/window/plugins-window-protocol.js';

const PACKAGE_JSON = 'extension/package.json';

/** Backend of the Plugins window: reads `.vsix` manifests (compatibility check and id before the install). */
@injectable()
export class PluginsWindowServerImpl implements PluginsWindowServer {

    @inject(ArchiveExtractor) protected readonly archives!: ArchiveExtractor;

    async readVsixManifest(file: string): Promise<VsixManifest> {
        if (!path.isAbsolute(file)) {
            throw new Error(`Not an absolute path: ${file}`);
        }
        const stat = await fs.promises.stat(file).catch(() => undefined);
        if (!stat?.isFile()) {
            throw new Error(`File not found: ${file}`);
        }
        let text: string;
        try {
            const files = await this.archives.readFiles(file, { format: 'zip', filter: entry => entry === PACKAGE_JSON });
            if (files.length === 0) {
                throw new Error(`${PACKAGE_JSON} is missing`);
            }
            text = files[0].data.toString('utf8');
        } catch (error) {
            throw new Error(`${path.basename(file)} is not a VS Code extension package: ${error instanceof Error ? error.message : String(error)}`);
        }
        let json: unknown;
        try {
            json = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
        } catch {
            throw new Error(`${path.basename(file)}: ${PACKAGE_JSON} is not valid JSON`);
        }
        const manifest = vsixManifestFromPackageJson(json);
        if (!manifest) {
            throw new Error(`${path.basename(file)}: ${PACKAGE_JSON} has no name or version`);
        }
        return manifest;
    }
}
