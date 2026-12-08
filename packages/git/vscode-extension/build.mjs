#!/usr/bin/env node
/**
 * Builds the `vscode.git` facade extension and installs it where Theia loads the built-in plugins:
 *   1. type-checks src/ together with the shared logic in ../src/common/facade (skip with --no-check);
 *   2. bundles src/extension.ts with esbuild into <out>/dist/extension.cjs (CommonJS, `vscode` external);
 *   3. copies package.json next to it.
 * <out> defaults to <repo>/plugins/vscode.git (`--out <dir>` overrides). The folder is a plain unpacked extension
 * (package.json at its root): Theia's local-dir deployer accepts it, `theia download:plugins` skips it (the id is not
 * in theiaPlugins) and never deletes it. Nothing is written into the source tree.
 * Usage: node packages/git/vscode-extension/build.mjs [--out <dir>] [--no-check] [--dev]
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { createRequire } from 'module';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const require = createRequire(import.meta.url);

const argv = process.argv.slice(2);
const outIndex = argv.indexOf('--out');
const out = path.resolve(outIndex >= 0 && argv[outIndex + 1] ? argv[outIndex + 1] : path.join(repoRoot, 'plugins', 'vscode.git'));
const check = !argv.includes('--no-check');
const dev = argv.includes('--dev');

const started = Date.now();
if (check) {
    const tsc = require.resolve('typescript/bin/tsc');
    execFileSync(process.execPath, [tsc, '-p', path.join(here, 'tsconfig.json')], { stdio: 'inherit' });
}

await build({
    entryPoints: [path.join(here, 'src', 'extension.ts')],
    outfile: path.join(out, 'dist', 'extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    // The plugin host provides the API as the `vscode` module; the sources import its typings as `@theia/plugin`.
    alias: { '@theia/plugin': 'vscode' },
    external: ['vscode'],
    sourcemap: dev ? 'inline' : false,
    legalComments: 'none',
    logLevel: 'warning'
});
fs.copyFileSync(path.join(here, 'package.json'), path.join(out, 'package.json'));
console.log(`vscode.git facade → ${path.relative(repoRoot, out) || out} (${Date.now() - started} ms)`);
