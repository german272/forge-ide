/**
 * This file can be edited to adjust the ESBuild build process.
 * To reset, delete this file and rerun theia build again.
 */
import { browserOptions, watch } from './gen-esbuild.browser.mjs';
import { nodeOptions } from './gen-esbuild.node.mjs';
import { electronOptions } from './gen-esbuild.electron.mjs';
import esbuild from 'esbuild';

// Forge: bundled fonts ship as separate files instead of base64 data URLs inside the CSS
// bundle, so they don't bloat the bundle the renderer has to parse at startup.
const browserContext = await esbuild.context({
    ...browserOptions,
    loader: { ...browserOptions.loader, '.woff2': 'file' }
});
// Forge (stage 7, packages/startup): Theia's fix-path runs `$SHELL -ilc env` synchronously as the very first thing
// of Electron main (0.4–0.6 s). Our replacement reads a cached login PATH and leaves the shell to the backend.
const forgeFixPathPlugin = {
    name: 'forge-fix-path',
    setup(build) {
        build.onResolve({ filter: /^(@theia\/core\/electron-shared\/fix-path|@theia\/electron\/shared\/fix-path|fix-path)$/ },
            args => build.resolve('@forge/startup/lib/electron-main/fix-path', { kind: args.kind, resolveDir: args.resolveDir }));
    }
};
const nodeContext = await esbuild.context({
    ...nodeOptions,
    entryPoints: {
        ...nodeOptions.entryPoints,
        // Forge (stage 7): `electron-main.js` becomes a tiny entry that enables the V8 compile cache before it loads
        // Theia's generated Electron main, bundled as `electron-main-bundle.js` (packages/startup/src/electron-main/bootstrap.ts).
        'electron-main': '@forge/startup/lib/electron-main/bootstrap',
        'electron-main-bundle': nodeOptions.entryPoints['electron-main']
    },
    plugins: [forgeFixPathPlugin, ...nodeOptions.plugins]
});
const electronContext = await esbuild.context(electronOptions);
// Forge (stage 7): the Plugin Profiler hook is preloaded into every plugin host process (`--require`), so it
// is a separate CommonJS file next to the backend bundle instead of a part of it.
const profilerHookContext = await esbuild.context({
    entryPoints: { 'forge-plugin-profiler-hook': '../../packages/plugins/lib/plugin-host/profiler-hook.js' },
    outdir: 'lib/backend',
    outExtension: { '.js': '.cjs' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: nodeOptions.target,
    minify: nodeOptions.minify,
    sourcemap: nodeOptions.sourcemap
});

if (watch) {
    await Promise.all([
        browserContext.watch(),
        nodeContext.watch(),
        electronContext.watch(),
        profilerHookContext.watch(),
    ]);
} else {
    try {
        await browserContext.rebuild();
        await browserContext.dispose();
        await nodeContext.rebuild();
        await nodeContext.dispose();
        await electronContext.rebuild();
        await electronContext.dispose();
        await profilerHookContext.rebuild();
        await profilerHookContext.dispose();
    } catch {
        process.exit(1);
    }
}
