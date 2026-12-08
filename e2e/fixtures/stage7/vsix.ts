import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

/**
 * Stage 7 e2e fixture: packs `hello-plugin/` (a tiny VS Code extension with the command «Forge Fixture: Say
 * Hello») into a `.vsix` with the system `zip`, so tests install a plugin without network. Read-only for other
 * suites: they may call buildFixtureVsix with their own options.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE_PLUGIN_DIR = path.join(here, 'hello-plugin');
export const FIXTURE_PLUGIN_ID = 'forge-fixture.hello-fixture';
export const FIXTURE_COMMAND_LABEL = 'Forge Fixture: Say Hello';
export const FIXTURE_COMMAND_MESSAGE = 'Hello from the Forge fixture plugin';

export interface FixtureVsixOptions {
    /** Folder for the .vsix; default a new temp folder. */
    readonly outDir?: string;
    readonly version?: string;
    /** `engines.vscode`, e.g. `^99.0.0` for a plugin that needs a newer API. */
    readonly engine?: string;
    /** Package name (the id is `forge-fixture.<name>`); default `hello-fixture`. */
    readonly name?: string;
    readonly displayName?: string;
}

export interface FixtureVsix {
    readonly path: string;
    readonly id: string;
    readonly version: string;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".md" ContentType="text/markdown"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>
`;

function vsixManifest(id: string, publisher: string, version: string, displayName: string, engine: string): string {
    return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${id}" Version="${version}" Publisher="${publisher}"/>
    <DisplayName>${displayName}</DisplayName>
    <Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${engine}"/></Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>
`;
}

/** Packs the fixture extension into `<outDir>/forge-fixture.<name>-<version>.vsix`. */
export function buildFixtureVsix(options: FixtureVsixOptions = {}): FixtureVsix {
    const pkg = JSON.parse(fs.readFileSync(path.join(FIXTURE_PLUGIN_DIR, 'package.json'), 'utf8')) as Record<string, unknown>;
    const name = options.name ?? String(pkg.name);
    const version = options.version ?? String(pkg.version);
    const engine = options.engine ?? (pkg.engines as Record<string, string>).vscode;
    const displayName = options.displayName ?? String(pkg.displayName);
    const publisher = String(pkg.publisher);
    const renamed = name !== String(pkg.name);
    // A renamed copy gets its own command, so both can be installed side by side.
    const contributes = renamed
        ? { commands: [{ command: `forgeFixture.${name.replace(/[^a-z0-9]/gi, '')}`, title: `Forge Fixture: Say Hello (${name})` }] }
        : pkg.contributes;
    const manifest = { ...pkg, name, version, displayName, engines: { vscode: engine }, contributes };

    const outDir = options.outDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'forge-vsix-'));
    fs.mkdirSync(outDir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-vsix-staging-'));
    try {
        const extension = path.join(staging, 'extension');
        fs.mkdirSync(extension);
        for (const file of fs.readdirSync(FIXTURE_PLUGIN_DIR)) {
            if (file !== 'package.json') {
                fs.copyFileSync(path.join(FIXTURE_PLUGIN_DIR, file), path.join(extension, file));
            }
        }
        fs.writeFileSync(path.join(extension, 'package.json'), JSON.stringify(manifest, undefined, 2));
        // extension.js reads its command from package.json.
        fs.writeFileSync(path.join(staging, '[Content_Types].xml'), CONTENT_TYPES);
        fs.writeFileSync(path.join(staging, 'extension.vsixmanifest'), vsixManifest(name, publisher, version, displayName, engine));
        const file = path.join(outDir, `${publisher}.${name}-${version}.vsix`);
        fs.rmSync(file, { force: true });
        execFileSync('zip', ['-q', '-r', '-X', file, '.'], { cwd: staging });
        return { path: file, id: `${publisher}.${name}`.toLowerCase(), version };
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}
