/**
 * Loaded into each plugin host process before Theia's plugin host code (stage 7, Plugin Profiler):
 * the backend adds `--require <lib/backend/forge-plugin-profiler-hook.cjs>` to the plugin host's NODE_OPTIONS
 * (node/runtime/profiler-env-contribution.ts). Bundled by applications/electron/esbuild.mjs as CommonJS:
 * do not use `import.meta` here. Implementation: ./hook-runtime.ts.
 */
import { installProfilerHook } from './hook-runtime.js';

installProfilerHook();
