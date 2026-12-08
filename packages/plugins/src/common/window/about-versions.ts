/** Version lines of the About dialog (stage 7): Forge, Theia, Electron, VS Code API. */

export interface AboutVersions {
    readonly forge?: string;
    readonly theia?: string;
    readonly electron?: string;
    readonly vscodeApi?: string;
}

/** `… Electron/45.4.1 …` in the renderer's user agent. */
export function electronVersionFromUserAgent(userAgent: string): string | undefined {
    return /\bElectron\/(\d+(?:\.\d+)*)/.exec(userAgent)?.[1];
}

/** Version of `@theia/core` among the Theia extensions of the application. */
export function theiaVersionFrom(extensions: readonly { readonly name: string; readonly version: string }[]): string | undefined {
    return extensions.find(extension => extension.name === '@theia/core')?.version;
}

export interface AboutLine {
    readonly key: keyof AboutVersions;
    readonly label: string;
    readonly value: string;
}

export function aboutLines(versions: AboutVersions): AboutLine[] {
    const lines: AboutLine[] = [];
    const add = (key: keyof AboutVersions, label: string): void => {
        const value = versions[key];
        if (value) {
            lines.push({ key, label, value });
        }
    };
    add('forge', 'Forge IDE');
    add('theia', 'Eclipse Theia');
    add('electron', 'Electron');
    add('vscodeApi', 'VS Code API');
    return lines;
}
