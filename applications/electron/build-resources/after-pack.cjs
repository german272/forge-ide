// electron-builder `afterPack` hook (runs before signing, once per architecture).
// 1. Native files for the target architecture: `yarn build` leaves natives of the build machine in lib/. For
//    another architecture scripts/package-mac.mjs prepares them in $FORGE_NATIVES_OVERLAY/darwin-<arch>/ (same
//    layout as lib/: backend/native/*, prebuilds/darwin-<arch>/*), copied over the app's lib/ here.
// 2. Drops node-pty prebuilds of other architectures and Electron's default_app.asar.
// 3. Checks every Mach-O file under Contents/Resources: a wrong-architecture native module would only fail at
//    runtime on the user's machine, so packaging fails instead.
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/** builder-util's Arch enum → our names / lipo's names. */
const ARCHES = { 1: { name: 'x64', lipo: 'x86_64' }, 3: { name: 'arm64', lipo: 'arm64' } };

/**
 * Mach-O files allowed to miss the target architecture, relative to Contents/Resources/app.
 * macos-trash (from the `trash` package, used to move files to the Trash) is published for x86_64 only and runs
 * under Rosetta on Apple silicon.
 */
const FOREIGN_ARCH_ALLOWED = new Set(['lib/backend/macos-trash']);

const MACHO_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

function isMachO(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.alloc(4);
        return fs.readSync(fd, buffer, 0, 4, 0) === 4 && MACHO_MAGICS.has(buffer.readUInt32BE(0));
    } finally {
        fs.closeSync(fd);
    }
}

function* walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            yield* walk(full);
        } else if (entry.isFile()) {
            yield full;
        }
    }
}

/** Architectures of a Mach-O file, undefined when lipo does not recognize it (e.g. a Java class file: same magic as a fat binary). */
function archesOf(file) {
    try {
        return execFileSync('lipo', ['-archs', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/);
    } catch {
        return undefined;
    }
}

module.exports = async function afterPack(context) {
    if (context.electronPlatformName !== 'darwin') {
        return;
    }
    const arch = ARCHES[context.arch];
    if (!arch) {
        throw new Error(`after-pack: unsupported architecture ${context.arch} (Forge packages arm64 and x64)`);
    }
    const appBundle = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const resources = path.join(appBundle, 'Contents', 'Resources');
    const appDir = path.join(resources, 'app');
    const lib = path.join(appDir, 'lib');

    const overlayRoot = process.env.FORGE_NATIVES_OVERLAY;
    const overlay = overlayRoot ? path.join(overlayRoot, `darwin-${arch.name}`) : undefined;
    if (overlay && fs.existsSync(overlay)) {
        let copied = 0;
        for (const source of walk(overlay)) {
            if (path.basename(source).startsWith('.')) {
                continue;
            }
            const target = path.join(lib, path.relative(overlay, source));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(source, target);
            fs.chmodSync(target, 0o755);
            copied++;
        }
        console.log(`  • after-pack: ${copied} native files for ${arch.name} from ${overlay}`);
    }

    // Electron's demo app, copied along with a local Electron distribution (electronDist); never used (the app/
    // folder takes precedence).
    fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });

    const prebuilds = path.join(lib, 'prebuilds');
    if (fs.existsSync(prebuilds)) {
        for (const entry of fs.readdirSync(prebuilds)) {
            if (entry !== `darwin-${arch.name}`) {
                fs.rmSync(path.join(prebuilds, entry), { recursive: true, force: true });
            }
        }
        if (!fs.existsSync(path.join(prebuilds, `darwin-${arch.name}`, 'pty.node'))) {
            throw new Error(`after-pack: lib/prebuilds/darwin-${arch.name}/pty.node is missing (node-pty for ${arch.name})`);
        }
    }

    const wrong = [];
    let checked = 0;
    for (const file of walk(resources)) {
        if (!isMachO(file)) {
            continue;
        }
        const arches = archesOf(file);
        if (!arches) {
            continue;
        }
        checked++;
        const relative = path.relative(appDir, file);
        if (!arches.includes(arch.lipo) && !FOREIGN_ARCH_ALLOWED.has(relative)) {
            wrong.push(`${path.relative(resources, file)} (${arches.join(', ')})`);
        }
    }
    if (wrong.length > 0) {
        throw new Error(`after-pack: native files without ${arch.lipo} in the ${arch.name} app:\n  ${wrong.join('\n  ')}`);
    }
    console.log(`  • after-pack: ${checked} Mach-O files in Contents/Resources contain ${arch.lipo}`);
};
