/**
 * V8 / Chromium flags that cut the memory of Forge's processes (stage 7, docs/stage7-design.md «Производительность»).
 *
 * V8 lets the young generation grow to 16 MB per semi-space (up to ~48 MB committed with the copy reserve) once a
 * process allocates fast, and a mostly idle IDE process keeps that memory afterwards. Forge's processes allocate
 * little per frame, so a 2 MB semi-space costs a few more sub-millisecond scavenges and saves ~50 MB in the renderer
 * (all project views share it) and ~14 MB in the backend.
 *
 * Environment knobs, for measurements: FORGE_RENDERER_JS_FLAGS / FORGE_BACKEND_FLAGS replace the defaults
 * (space-separated flags, `none` for no flags).
 */
export const RENDERER_JS_FLAGS_ENV = 'FORGE_RENDERER_JS_FLAGS';
export const BACKEND_FLAGS_ENV = 'FORGE_BACKEND_FLAGS';

export const DEFAULT_RENDERER_JS_FLAGS: readonly string[] = ['--max-semi-space-size=2'];
export const DEFAULT_BACKEND_FLAGS: readonly string[] = ['--max-semi-space-size=2'];

export function flagsFromEnv(value: string | undefined, defaults: readonly string[]): string[] {
    if (value === undefined) {
        return [...defaults];
    }
    const trimmed = value.trim();
    return trimmed === '' || trimmed === 'none' ? [] : trimmed.split(/\s+/);
}

/** Name of a flag: `--max-semi-space-size=2` → `--max-semi-space-size`; `--no-x` and `--x` are the same flag. */
function flagName(flag: string): string {
    return flag.split('=')[0].replace(/^--no-/, '--').replace(/_/g, '-');
}

/** `existing` flags with `added` ones; an added flag replaces an existing one of the same name. */
export function mergeFlags(existing: readonly string[], added: readonly string[]): string[] {
    const names = new Set(added.map(flagName));
    return [...existing.filter(flag => !names.has(flagName(flag))), ...added];
}

/** Value of Chromium's `--js-flags` (space-separated) with Forge's renderer flags. */
export function rendererJsFlags(existing: string, env: Readonly<Record<string, string | undefined>>): string {
    const current = existing.trim() ? existing.trim().split(/\s+/) : [];
    return mergeFlags(current, flagsFromEnv(env[RENDERER_JS_FLAGS_ENV], DEFAULT_RENDERER_JS_FLAGS)).join(' ');
}

/** `execArgv` of the backend fork. */
export function backendExecArgv(existing: readonly string[], env: Readonly<Record<string, string | undefined>>): string[] {
    return mergeFlags(existing, flagsFromEnv(env[BACKEND_FLAGS_ENV], DEFAULT_BACKEND_FLAGS));
}
