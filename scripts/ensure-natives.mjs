#!/usr/bin/env node
// Re-copies the native executables of the production bundle after `theia build`.
// @theia/bundle-plugin copies them in esbuild's onEnd without awaiting the copy, so the build can
// exit while a large file is half written (seen: native/rg 40 KB of 4.5 MB → Find in Files finds
// nothing, spawn-helper 40 KB of 50 KB). We can't patch node_modules, so the build runs this step.
// Usage: node scripts/ensure-natives.mjs [applications/electron]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.resolve(process.argv[2] ?? path.join(repo, 'applications', 'electron'));
const lib = path.join(appDir, 'lib');

const platform = `${process.platform}-${process.arch}`;
const exe = process.platform === 'win32' ? '.exe' : '';

/** Node's lookup of `node_modules/<name>` from `from` upwards (works for packages whose `exports` hide package.json). */
function packageDir(name, from = appDir) {
    for (let dir = from; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return fs.realpathSync(candidate);
        }
        if (path.dirname(dir) === dir) {
            throw new Error(`ensure-natives: package ${name} not found from ${from}`);
        }
    }
}

const ptyDir = packageDir('node-pty', packageDir('@theia/process'));
const files = [
    [path.join(packageDir(`@vscode/ripgrep-${process.platform}-${process.arch}`, packageDir('@vscode/ripgrep', packageDir('@theia/search-in-workspace'))), 'bin', `rg${exe}`),
        path.join(lib, 'backend', 'native', `rg${exe}`)],
    [path.join(ptyDir, 'prebuilds', platform, 'pty.node'), path.join(lib, 'prebuilds', platform, 'pty.node')]
];
if (process.platform === 'darwin') {
    files.push([path.join(ptyDir, 'prebuilds', platform, 'spawn-helper'), path.join(lib, 'prebuilds', platform, 'spawn-helper')]);
    files.push([path.join(packageDir('trash', packageDir('@theia/filesystem')), 'lib', 'macos-trash'), path.join(lib, 'backend', 'macos-trash')]);
}

/**
 * Copies `source` to `target` through a fresh inode (copy to a temp file, then rename over).
 * On Apple silicon the kernel caches a Mach-O's code signature per vnode: rewriting an executable
 * that has already run in place (even with identical bytes, as the bundle plugin does on every
 * build) makes every later exec of it die with SIGKILL. A dead spawn-helper kills every terminal at
 * birth, and the terminal strip then respawns shells in a loop.
 */
function replace(source, target) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}`;
    fs.copyFileSync(source, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, target);
}

let fixed = 0;
for (const [source, target] of files) {
    if (!fs.existsSync(source)) {
        console.warn(`ensure-natives: source missing, skipped: ${source}`);
        continue;
    }
    const expected = fs.statSync(source).size;
    const actual = fs.existsSync(target) ? fs.statSync(target).size : -1;
    // Always replaced, not only when the size differs: the bundle plugin rewrites these in place.
    replace(source, target);
    if (actual !== expected) {
        fixed++;
        console.log(`ensure-natives: ${path.relative(appDir, target)} was ${actual < 0 ? 'missing' : `${actual} B`}, copied ${expected} B`);
    }
    if (fs.statSync(target).size !== expected) {
        console.error(`ensure-natives: ${target} still differs from ${source}`);
        process.exit(1);
    }
}
console.log(`ensure-natives: ${files.length} native files replaced, ${fixed} were damaged`);
