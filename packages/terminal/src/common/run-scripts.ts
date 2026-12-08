import type { ProjectScript } from './terminal-protocol.js';

/** Script names a project is usually started with, best first. */
const PREFERRED_NAMES = ['dev', 'start', 'serve', 'watch', 'run'];

/** The run configuration selected when the user has not picked one: dev / start / … else the first script. */
export function defaultScriptId(scripts: readonly Pick<ProjectScript, 'id' | 'name'>[]): string | undefined {
    for (const name of PREFERRED_NAMES) {
        const match = scripts.find(script => script.name === name);
        if (match) {
            return match.id;
        }
    }
    return scripts[0]?.id;
}

/** The file a script comes from (its id is `${source}:${relativeFile}:${name}`), e.g. `package.json`. */
export function scriptFile(script: { readonly id: string; readonly source: string; readonly name: string }): string {
    const prefix = `${script.source}:`;
    const suffix = `:${script.name}`;
    if (script.id.startsWith(prefix) && script.id.endsWith(suffix) && script.id.length > prefix.length + suffix.length) {
        return script.id.slice(prefix.length, script.id.length - suffix.length);
    }
    return script.source;
}
