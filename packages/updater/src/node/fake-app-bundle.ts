import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Test fixture (unit tests and e2e): a tiny ad-hoc signed `Forge IDE.app` whose executable is a shell script.
 * When launched (`open -n`), it appends its version to `launchMarker` (if given) and exits; `LSUIElement` keeps
 * it out of the Dock.
 */
export interface FakeAppOptions {
    readonly version: string;
    /** Bundle folder name, default `Forge IDE.app`. */
    readonly name?: string;
    /** File the app appends `launched <version>` to when it runs. */
    readonly launchMarker?: string;
    /** Sign ad-hoc (`codesign -s -`), default true. */
    readonly sign?: boolean;
}

function plistEscape(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function shellQuote(text: string): string {
    return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** Creates `<parentDir>/<name>` and returns its path. */
export function createFakeAppBundle(parentDir: string, options: FakeAppOptions): string {
    const app = path.join(parentDir, options.name ?? 'Forge IDE.app');
    const macos = path.join(app, 'Contents', 'MacOS');
    fs.mkdirSync(macos, { recursive: true });
    const version = plistEscape(options.version);
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>forge-fake</string>
    <key>CFBundleIdentifier</key><string>dev.forge.ide.updater-fixture</string>
    <key>CFBundleName</key><string>Forge IDE</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>${version}</string>
    <key>CFBundleVersion</key><string>${version}</string>
    <key>LSUIElement</key><true/>
</dict>
</plist>
`);
    const marker = options.launchMarker ? `echo ${shellQuote(`launched ${options.version}`)} >> ${shellQuote(options.launchMarker)}\n` : '';
    const executable = path.join(macos, 'forge-fake');
    fs.writeFileSync(executable, `#!/bin/sh\n${marker}exit 0\n`);
    fs.chmodSync(executable, 0o755);
    if (options.sign !== false) {
        execFileSync('/usr/bin/codesign', ['--sign', '-', '--force', '--deep', app], { stdio: 'ignore' });
    }
    return app;
}

/** Zips a bundle the way electron-builder does (`ditto -c -k --keepParent`). */
export function zipAppBundle(app: string, zipPath: string): string {
    fs.mkdirSync(path.dirname(zipPath), { recursive: true });
    fs.rmSync(zipPath, { force: true });
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zipPath], { stdio: 'ignore' });
    return zipPath;
}
