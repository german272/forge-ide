#!/usr/bin/env node
// Packages Forge IDE for macOS with electron-builder (config: applications/electron/electron-builder.yml).
// Never publishes (publish: 'never'); publishing is .github/workflows/release.yml's job.
//
//   yarn package:mac [--arch arm64|x64|all] [--version X] [--dir] [--target dmg,zip] [--output <dir>]
//
//   --arch     architecture (default: this machine's). `all` builds arm64 and x64 in one run, so latest-mac.yml
//              lists both zips.
//   --version  version of the packaged app and the artifact names (electron-builder extraMetadata.version);
//              default: applications/electron/package.json. Used by the update e2e test (0.0.1 → 0.0.2).
//   --dir      only the unpacked app (dist/mac-arm64/Forge IDE.app; for x64 electron-builder names it dist/mac/).
//   --target   distributable formats, default dmg,zip.
//   --output   output folder instead of <repo>/dist.
//
// Needs a production build first: `yarn build`. Must run under scripts/app-lock.sh when other agents may rebuild.
//
// Signing: ad-hoc by default. CSC_NAME (an identity in the keychain) or CSC_LINK (+ CSC_KEY_PASSWORD, a .p12)
// switch to the Developer ID certificate; then electron-builder notarizes when APPLE_API_KEY / APPLE_API_KEY_ID /
// APPLE_API_ISSUER, or APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID, or APPLE_KEYCHAIN_PROFILE are set.
//
// Architectures: lib/ holds natives of the build machine. For the other one the script prepares them in
// <output>/.natives/darwin-<arch>/ (after-pack.cjs copies them into the app): node-pty's prebuilds, ripgrep and
// @parcel/watcher from their per-arch packages (node_modules or the yarn offline cache, same versions as
// installed), and keytar / drivelist / native-keymap cross-compiled with node-gyp against the cached Electron
// headers (~/.electron-gyp). electron-builder downloads the Electron zip of that arch once (~120 MB, cached in
// ~/Library/Caches/electron).
import { execFileSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(repo, 'applications', 'electron');
const lib = path.join(appDir, 'lib');
const require = createRequire(import.meta.url);

const ARCHES = ['arm64', 'x64'];
const LIPO_ARCH = { arm64: 'arm64', x64: 'x86_64' };
const TARGETS = ['dmg', 'zip'];

function fail(message) {
    console.error(`package-mac: ${message}`);
    process.exit(1);
}

function parseArgs(argv) {
    const options = { arch: process.arch, version: undefined, dir: false, targets: TARGETS, output: path.join(repo, 'dist') };
    for (let i = 0; i < argv.length; i++) {
        const [flag, inline] = argv[i].split(/=(.*)/s, 2);
        const value = () => inline ?? argv[++i] ?? fail(`${flag} needs a value`);
        switch (flag) {
            case '--arch': options.arch = value(); break;
            case '--version': options.version = value(); break;
            case '--dir': options.dir = true; break;
            case '--target': options.targets = value().split(',').map(it => it.trim()).filter(Boolean); break;
            case '--output': options.output = path.resolve(value()); break;
            case '--help': case '-h':
                console.log('yarn package:mac [--arch arm64|x64|all] [--version X] [--dir] [--target dmg,zip] [--output <dir>]');
                process.exit(0);
                break;
            default: fail(`unknown option ${argv[i]}`);
        }
    }
    const arches = options.arch === 'all' ? ARCHES : [options.arch];
    if (!arches.every(arch => ARCHES.includes(arch))) {
        fail(`--arch must be arm64, x64 or all (got ${options.arch})`);
    }
    if (!options.targets.every(target => TARGETS.includes(target)) || options.targets.length === 0) {
        fail(`--target must be a list of ${TARGETS.join(', ')}`);
    }
    if (options.version !== undefined && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.version)) {
        fail(`--version must be semver like 1.2.3 (got ${options.version})`);
    }
    return { ...options, arches };
}

function archesOf(file) {
    return execFileSync('lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/);
}

/** The production build must exist, be recent (includes @forge/installer) and carry natives of this machine. */
function checkBuild() {
    const required = ['backend/electron-main.js', 'backend/main.js', 'backend/plugin-host.js', 'frontend/index.html', 'frontend/bundle.js'];
    const missing = required.filter(file => !fs.existsSync(path.join(lib, file)));
    if (missing.length > 0) {
        fail(`applications/electron/lib is incomplete (missing ${missing.join(', ')}): run "yarn build" first`);
    }
    const bundle = fs.readFileSync(path.join(lib, 'frontend', 'bundle.js'));
    if (bundle.subarray(Math.max(0, bundle.length - 200)).toString('utf8').includes('sourceMappingURL')) {
        fail('applications/electron/lib is a development build (yarn build:dev): run "yarn build" (production) first');
    }
    const generatedMain = path.join(appDir, 'src-gen', 'backend', 'electron-main.js');
    if (!fs.existsSync(generatedMain) || !fs.readFileSync(generatedMain, 'utf8').includes('@forge/installer')) {
        fail('the build predates @forge/installer (src-gen/backend/electron-main.js does not load it): run "yarn build"');
    }
    if (!fs.existsSync(path.join(repo, 'plugins', 'vscode.git', 'package.json'))) {
        fail('plugins/vscode.git (the git facade) is missing: run "yarn build"');
    }
    const pty = path.join(lib, 'prebuilds', `darwin-${process.arch}`, 'pty.node');
    for (const file of [pty, path.join(lib, 'backend', 'native', 'rg'), path.join(lib, 'backend', 'native', 'watcher.node')]) {
        if (!fs.existsSync(file) || !archesOf(file).includes(LIPO_ARCH[process.arch])) {
            fail(`${path.relative(repo, file)} is missing or not ${process.arch}: run "yarn build"`);
        }
    }
}

/** Node's lookup of node_modules/<name> from `from` upwards. */
function packageDir(name, from = appDir) {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return fs.realpathSync(candidate);
        }
        if (path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

function versionOf(dir) {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
}

/** Exact version a package pins for one of its per-platform optional dependencies. */
function optionalDependencyVersion(dir, name) {
    const version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).optionalDependencies?.[name];
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
        fail(`${path.relative(repo, dir)} does not pin ${name} to an exact version (${version ?? 'missing'})`);
    }
    return version;
}

let yarnCache;
function yarnCacheDir() {
    if (yarnCache === undefined) {
        try {
            yarnCache = execFileSync('yarn', ['cache', 'dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch {
            yarnCache = '';
        }
    }
    return yarnCache;
}

/**
 * A per-arch optional dependency (e.g. @vscode/ripgrep-darwin-x64) at `version`: from node_modules or from the
 * yarn offline cache (yarn keeps the packages it fetched for other platforms). Undefined when neither has it.
 */
function platformPackage(name, version) {
    const installed = packageDir(name);
    if (installed && versionOf(installed) === version) {
        return installed;
    }
    const cache = yarnCacheDir();
    if (!cache || !fs.existsSync(cache)) {
        return undefined;
    }
    const prefix = `npm-${name.replace('/', '-')}-${version}-`;
    for (const entry of fs.readdirSync(cache)) {
        if (entry.startsWith(prefix)) {
            const dir = path.join(cache, entry, 'node_modules', name);
            if (fs.existsSync(path.join(dir, 'package.json')) && versionOf(dir) === version) {
                return dir;
            }
        }
    }
    return undefined;
}

/** node-gyp rebuild of a native module for Electron and `arch`, in a temp copy (node_modules is never touched). */
function crossCompile(name, arch, electronVersion, workDir) {
    const source = packageDir(name, packageDir('@theia/core') ?? appDir) ?? packageDir(name);
    if (!source) {
        fail(`cannot find ${name} in node_modules`);
    }
    const copy = path.join(workDir, name);
    fs.cpSync(source, copy, { recursive: true, filter: file => path.relative(source, file).split(path.sep)[0] !== 'build' });
    const nodeGyp = path.join(packageDir('node-gyp'), 'bin', 'node-gyp.js');
    const devdir = path.join(os.homedir(), '.electron-gyp');
    console.log(`package-mac: node-gyp ${name} for Electron ${electronVersion} ${arch}`);
    execFileSync(process.execPath, [nodeGyp, 'rebuild', `--arch=${arch}`, `--target=${electronVersion}`,
        '--dist-url=https://electronjs.org/headers', `--devdir=${devdir}`, '--loglevel=error'], { cwd: copy, stdio: ['ignore', 'ignore', 'inherit'] });
    const built = fs.readdirSync(path.join(copy, 'build', 'Release')).find(file => file.endsWith('.node'));
    if (!built) {
        fail(`node-gyp produced no .node file for ${name}`);
    }
    return path.join(copy, 'build', 'Release', built);
}

/**
 * Natives for an architecture other than this machine's, laid out like lib/ (backend/native/*,
 * prebuilds/darwin-<arch>/*). Reused while the sources are unchanged (stamp file).
 */
function prepareNatives(arch, outputDir) {
    const overlayRoot = path.join(outputDir, '.natives');
    const overlay = path.join(overlayRoot, `darwin-${arch}`);
    const electronVersion = versionOf(packageDir('electron'));
    const ptyDir = packageDir('node-pty', packageDir('@theia/process'));
    const ripgrep = packageDir('@vscode/ripgrep', packageDir('@theia/search-in-workspace'));
    const watcher = packageDir('@parcel/watcher', packageDir('@theia/filesystem'));
    const ripgrepVersion = optionalDependencyVersion(ripgrep, `@vscode/ripgrep-darwin-${arch}`);
    const watcherVersion = optionalDependencyVersion(watcher, `@parcel/watcher-darwin-${arch}`);
    const sources = {
        rg: platformPackage(`@vscode/ripgrep-darwin-${arch}`, ripgrepVersion),
        watcher: platformPackage(`@parcel/watcher-darwin-${arch}`, watcherVersion)
    };
    const missing = [];
    if (!sources.rg) {
        missing.push(`@vscode/ripgrep-darwin-${arch}@${ripgrepVersion}`);
    }
    if (!sources.watcher) {
        missing.push(`@parcel/watcher-darwin-${arch}@${watcherVersion}`);
    }
    if (missing.length > 0) {
        fail(`natives for ${arch} need ${missing.join(' and ')}, found neither in node_modules nor in the yarn cache ` +
            `(${yarnCacheDir() || 'unknown'}). They are the ${arch} variants of installed packages; put them into the cache with ` +
            `"yarn cache" (e.g. install once with --ignore-platform on a machine of that arch) or package on a ${arch} Mac.`);
    }
    const stamp = JSON.stringify({ electronVersion, pty: versionOf(ptyDir), ripgrepVersion, watcherVersion,
        modules: ['keytar', 'drivelist', 'native-keymap'].map(name => `${name}@${versionOf(packageDir(name))}`) });
    const stampFile = path.join(overlayRoot, `darwin-${arch}.stamp`);
    if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) {
        console.log(`package-mac: natives for ${arch} are up to date in ${path.relative(repo, overlay)}`);
        return overlayRoot;
    }
    fs.rmSync(overlay, { recursive: true, force: true });
    fs.rmSync(stampFile, { force: true });
    const native = path.join(overlay, 'backend', 'native');
    const prebuilds = path.join(overlay, 'prebuilds', `darwin-${arch}`);
    fs.mkdirSync(native, { recursive: true });
    fs.mkdirSync(prebuilds, { recursive: true });
    for (const file of ['pty.node', 'spawn-helper']) {
        fs.copyFileSync(path.join(ptyDir, 'prebuilds', `darwin-${arch}`, file), path.join(prebuilds, file));
    }
    fs.copyFileSync(path.join(sources.rg, 'bin', 'rg'), path.join(native, 'rg'));
    fs.copyFileSync(path.join(sources.watcher, 'watcher.node'), path.join(native, 'watcher.node'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-natives-'));
    try {
        for (const [name, file] of [['keytar', 'keytar.node'], ['drivelist', 'drivelist.node'], ['native-keymap', 'keymapping.node']]) {
            fs.copyFileSync(crossCompile(name, arch, electronVersion, work), path.join(native, file));
        }
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
    for (const dir of [native, prebuilds]) {
        for (const file of fs.readdirSync(dir)) {
            const full = path.join(dir, file);
            fs.chmodSync(full, 0o755);
            if (!archesOf(full).includes(LIPO_ARCH[arch])) {
                fail(`${full} is not ${arch}`);
            }
        }
    }
    fs.writeFileSync(stampFile, stamp);
    console.log(`package-mac: natives for ${arch} prepared in ${path.relative(repo, overlay)}`);
    return overlayRoot;
}

/** owner/repo for the GitHub publish provider from package.json → forge.updates.github (placeholder in the yml when empty). */
function githubRepository() {
    const pck = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    const value = (pck.forge?.updates?.github ?? '').trim();
    if (!value) {
        return undefined;
    }
    const match = value.match(/^([\w.-]+)\/([\w.-]+)$/);
    if (!match) {
        fail(`package.json forge.updates.github must be "owner/name" (got "${value}")`);
    }
    return { owner: match[1], repo: match[2] };
}

const NOTARIZE_VARIABLES = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER', 'APPLE_KEYCHAIN', 'APPLE_KEYCHAIN_PROFILE'];

/** Signing part of the config overrides; mutates `env` (ad-hoc builds never notarize). */
function signing(env) {
    const name = env.CSC_NAME?.trim();
    if (name || env.CSC_LINK) {
        // Without CSC_NAME electron-builder picks the "Developer ID Application" certificate imported from CSC_LINK.
        const identity = name || 'Developer ID Application';
        const notarize = NOTARIZE_VARIABLES.some(variable => env[variable]);
        console.log(`package-mac: signing with "${identity}"${notarize ? ', notarizing' : ' (no APPLE_* variables: not notarized)'}`);
        return { identity };
    }
    for (const variable of NOTARIZE_VARIABLES) {
        delete env[variable];
    }
    delete env.CSC_KEY_PASSWORD;
    console.log('package-mac: ad-hoc signature (set CSC_NAME or CSC_LINK for Developer ID)');
    return { identity: '-', notarize: false };
}

function sizeOf(file) {
    const stat = fs.statSync(file);
    if (!stat.isDirectory()) {
        return stat.size;
    }
    return Number(execFileSync('du', ['-sk', file], { encoding: 'utf8' }).split('\t')[0]) * 1024;
}

function formatMb(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function appBundlePath(outputDir, arch) {
    return path.join(outputDir, arch === 'x64' ? 'mac' : `mac-${arch}`, 'Forge IDE.app');
}

async function main() {
    if (process.platform !== 'darwin') {
        fail('macOS only');
    }
    const options = parseArgs(process.argv.slice(2));
    checkBuild();
    fs.mkdirSync(options.output, { recursive: true });

    // electron-builder reads the signing / notarization variables from process.env.
    const env = process.env;
    const foreign = options.arches.filter(arch => arch !== process.arch);
    if (foreign.length > 0) {
        let overlayRoot;
        for (const arch of foreign) {
            overlayRoot = prepareNatives(arch, options.output);
        }
        env.FORGE_NATIVES_OVERLAY = overlayRoot;
    } else {
        delete env.FORGE_NATIVES_OVERLAY;
    }

    const repository = githubRepository();
    const config = {
        directories: { output: options.output },
        mac: signing(env),
        ...(options.version ? { extraMetadata: { version: options.version } } : {}),
        ...(repository ? { publish: { provider: 'github', ...repository } } : {}),
        // The local Electron (no download) when it matches the only architecture built.
        ...(options.arches.length === 1 && options.arches[0] === process.arch
            ? { electronDist: path.join(packageDir('electron'), 'dist') } : {})
    };
    if (!repository) {
        console.log('package-mac: forge.updates.github is empty, latest-mac.yml is written with the placeholder repository');
    }

    // electron-builder resolves the hook paths of the yml (./build-resources/…) against the working directory.
    process.chdir(appDir);
    const { build, Platform, Arch } = require('electron-builder');
    const targets = Platform.MAC.createTarget(options.dir ? ['dir'] : options.targets, ...options.arches.map(arch => Arch[arch]));
    const started = Date.now();
    const artifacts = await build({ projectDir: appDir, targets, config, publish: 'never' });

    console.log(`\npackage-mac: done in ${((Date.now() - started) / 1000).toFixed(0)} s → ${path.relative(repo, options.output) || '.'}`);
    for (const arch of options.arches) {
        const bundle = appBundlePath(options.output, arch);
        if (fs.existsSync(bundle)) {
            console.log(`  ${path.relative(repo, bundle)}  ${formatMb(sizeOf(bundle))}`);
        }
    }
    for (const file of artifacts.filter(it => !it.endsWith('.blockmap'))) {
        console.log(`  ${path.relative(repo, file)}  ${formatMb(sizeOf(file))}`);
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
