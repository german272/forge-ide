import * as path from 'path';

/**
 * Environment of the packaged app (stage 7). Pure logic: the electron-main module feeds it with Electron's
 * values and applies the result to `process.env` before Theia forks the backend, which passes the variables on
 * to plugin hosts and terminals.
 *
 * Layout of `Forge IDE.app/Contents/Resources` (applications/electron/electron-builder.yml):
 *   app/          package.json + lib/ (THEIA_APP_PROJECT_PATH; bundles and native files, no node_modules)
 *   plugins/      built-in VS Code extensions (theiaPlugins and the vscode.git facade)
 *   bin/forge     command line launcher
 */

export interface PackagedEnvironmentInput {
    /** Electron's `app.isPackaged`: false for `yarn start` and the e2e / perf launcher. */
    readonly isPackaged: boolean;
    /** Electron's `process.resourcesPath` (`…/Forge IDE.app/Contents/Resources`). */
    readonly resourcesPath: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    /** BCP 47 tag of the user's first preferred language (`app.getPreferredSystemLanguages()[0]`), e.g. `en-US`. */
    readonly systemLocale?: string;
    /** Whether a POSIX locale (e.g. `en_US.UTF-8`) is installed (`/usr/share/locale/<name>`). */
    readonly localeExists?: (name: string) => boolean;
}

/** Folder of the built-in VS Code extensions inside the bundle. */
export function builtinPluginsDir(resourcesPath: string): string {
    return path.join(resourcesPath, 'plugins');
}

/** The command line launcher inside the bundle. */
export function cliLauncherPath(resourcesPath: string): string {
    return path.join(resourcesPath, 'bin', 'forge');
}

/** `en-US` → `en_US.UTF-8`; undefined for anything that is not language-region. */
export function posixLocale(bcp47: string | undefined): string | undefined {
    const match = bcp47?.trim().match(/^([a-zA-Z]{2,3})[-_]([a-zA-Z]{2})\b/);
    return match ? `${match[1].toLowerCase()}_${match[2].toUpperCase()}.UTF-8` : undefined;
}

export const FALLBACK_LOCALE = 'en_US.UTF-8';

/**
 * Variables to set in the packaged app (empty in the development app: the dev launcher and `yarn start`
 * configure everything themselves). Never overrides a variable that is already set — tests and users win.
 *   THEIA_DEFAULT_PLUGINS  `local-dir:<Resources>/plugins` (the dev app gets `--plugins=local-dir:../../plugins`)
 *   LANG                   an app started from Finder / Dock gets no locale, so terminals, git and language
 *                          servers would run in the C locale (non-ASCII text broken); macOS Terminal sets LANG
 *                          the same way.
 */
export function packagedEnvironment(input: PackagedEnvironmentInput): Record<string, string> {
    if (!input.isPackaged) {
        return {};
    }
    const result: Record<string, string> = {};
    if (input.env.THEIA_DEFAULT_PLUGINS === undefined) {
        result.THEIA_DEFAULT_PLUGINS = `local-dir:${builtinPluginsDir(input.resourcesPath)}`;
    }
    if (!input.env.LANG && !input.env.LC_ALL && !input.env.LC_CTYPE) {
        const preferred = posixLocale(input.systemLocale);
        const exists = input.localeExists ?? (() => true);
        result.LANG = preferred && exists(preferred) ? preferred : FALLBACK_LOCALE;
    }
    return result;
}
