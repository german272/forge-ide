/**
 * Automatic terminal tab names (spec "Скрипты проекта в один клик": `npm run dev` → `dev`).
 * Pure functions, no Theia imports.
 */

/** Longest auto name; longer ones are cut with an ellipsis. */
export const AUTO_NAME_MAX_LENGTH = 24;

/** Default name of a terminal when nothing is known about its shell. */
export const DEFAULT_TERMINAL_NAME = 'Terminal';

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'cnpm']);
/** `npm <alias>` subcommands that name a script themselves. */
const NPM_LIFECYCLE: Readonly<Record<string, string>> = { start: 'start', test: 'test', t: 'test', tst: 'test', stop: 'stop', restart: 'restart' };
const NPM_RUN = new Set(['run', 'run-script', 'rum', 'urn']);
const TASK_RUNNERS = new Set(['make', 'gmake', 'just', 'task', 'rake', 'invoke', 'mvn', 'gradle', 'gradlew', 'ant', 'ninja', 'nx', 'turbo']);
const SUBCOMMAND_TOOLS = new Set(['cargo', 'go', 'dotnet', 'mix', 'flutter', 'dart', 'swift', 'poetry', 'uv', 'pdm', 'hatch', 'rails', 'ng', 'vite', 'next', 'nuxt', 'expo', 'docker-compose']);
const SCRIPT_RUNNERS = new Set(['python', 'python3', 'python2', 'py', 'node', 'ruby', 'perl', 'php', 'deno', 'bun', 'tsx', 'ts-node', 'bash', 'sh', 'zsh', 'fish', 'pwsh', 'powershell']);
const WRAPPERS = new Set(['sudo', 'time', 'nohup', 'exec', 'command', 'builtin', 'env', 'nice', 'caffeinate']);
const EXECUTABLE_SUFFIX = /\.(exe|cmd|bat|com|ps1)$/i;

/** `/usr/bin/zsh` → `zsh`, `C:\Program Files\PowerShell\7\pwsh.exe` → `pwsh`, `-zsh` (login shell) → `zsh`. */
export function shellDisplayName(shell: string | undefined): string {
    if (!shell) {
        return DEFAULT_TERMINAL_NAME;
    }
    const name = basename(shell.trim()).replace(EXECUTABLE_SUFFIX, '').replace(/^-/, '');
    return name || DEFAULT_TERMINAL_NAME;
}

/**
 * Tab name for a command line, or undefined when the line is empty.
 *
 *   npm run dev / yarn dev / pnpm dev / bun run dev → dev
 *   npm test / npm start                            → test / start
 *   make test / just build / ./gradlew build        → test / build / build
 *   cargo run / go test ./...                       → run / test
 *   python manage.py runserver                      → runserver
 *   python -m http.server / node server.js          → http.server / server
 *   FOO=1 sudo vim notes.txt                        → vim
 */
export function autoNameFromCommand(commandLine: string | undefined): string | undefined {
    if (!commandLine) {
        return undefined;
    }
    // Only the first command of a pipeline / list names the tab.
    const first = commandLine.split(/\s*(?:&&|\|\||;|\|)\s*/)[0] ?? '';
    const words = splitWords(first);
    while (words.length > 0 && (isAssignment(words[0]) || WRAPPERS.has(words[0]))) {
        words.shift();
    }
    if (words.length === 0) {
        return undefined;
    }
    const tool = basename(words[0]).replace(EXECUTABLE_SUFFIX, '');
    const args = words.slice(1);
    return clip(nameFor(tool, args) ?? tool);
}

/** The name a tab shows when it is not locked: the running / last command, else the shell. */
export function autoTabName(command: string | undefined, shell: string | undefined): string {
    return autoNameFromCommand(command) ?? shellDisplayName(shell);
}

function nameFor(tool: string, args: readonly string[]): string | undefined {
    const positional = args.filter(arg => !arg.startsWith('-'));
    if (PACKAGE_MANAGERS.has(tool)) {
        return packageManagerName(tool, args);
    }
    if (tool === 'npx' || tool === 'pnpx' || tool === 'bunx') {
        return positional[0] ? basename(positional[0]) : undefined;
    }
    if (TASK_RUNNERS.has(tool)) {
        // `make -C dir test VERBOSE=1` → test; flags with values are rare enough to ignore.
        return positional.find(arg => !isAssignment(arg));
    }
    if (tool === 'composer' || tool === 'deno') {
        if (positional[0] === 'run' || positional[0] === 'run-script' || positional[0] === 'task') {
            return positional[1] ? scriptBaseName(positional[1]) : positional[0];
        }
        return positional[0];
    }
    if (tool === 'docker' && positional[0] === 'compose') {
        return positional[1] ? `compose ${positional[1]}` : 'compose';
    }
    if (SUBCOMMAND_TOOLS.has(tool)) {
        return positional[0];
    }
    if (SCRIPT_RUNNERS.has(tool)) {
        const moduleIndex = args.indexOf('-m');
        if (moduleIndex >= 0 && args[moduleIndex + 1]) {
            return args[moduleIndex + 1];
        }
        const script = positional[0];
        if (!script) {
            return undefined;
        }
        const base = scriptBaseName(script);
        // Django and friends: `python manage.py runserver` → runserver.
        if ((base === 'manage' || base === 'artisan' || base === 'console') && positional[1]) {
            return positional[1];
        }
        return base;
    }
    return undefined;
}

/** Package manager flags followed by a value (`pnpm --filter web dev`, `npm -w api run dev`). */
const VALUE_FLAGS = new Set(['--filter', '-F', '--dir', '-C', '--cwd', '--prefix', '--workspace', '-w']);

function packageManagerName(tool: string, args: readonly string[]): string | undefined {
    const positional: string[] = [];
    for (let index = 0; index < args.length; index++) {
        if (VALUE_FLAGS.has(args[index])) {
            index++;
        } else if (!args[index].startsWith('-')) {
            positional.push(args[index]);
        }
    }
    const sub = positional[0];
    if (!sub) {
        return tool;
    }
    if (NPM_RUN.has(sub)) {
        return positional[1] ?? sub;
    }
    if (NPM_LIFECYCLE[sub]) {
        return NPM_LIFECYCLE[sub];
    }
    if (/\.[cm]?[jt]sx?$/.test(sub)) {
        // `bun server.ts`
        return scriptBaseName(sub);
    }
    if (sub === 'exec' || sub === 'dlx' || sub === 'x') {
        return positional[1] ? basename(positional[1]) : sub;
    }
    if (tool === 'npm') {
        // `npm install`, `npm ci`: the npm subcommand itself.
        return sub;
    }
    // yarn / pnpm / bun: `yarn dev` runs the script `dev`; `yarn install` names itself too.
    return sub;
}

/** Splits a command line into words, honouring simple single / double quotes. */
export function splitWords(line: string): string[] {
    const words: string[] = [];
    let current = '';
    let quote: string | undefined;
    let hasWord = false;
    for (const char of line.trim()) {
        if (quote) {
            if (char === quote) {
                quote = undefined;
            } else {
                current += char;
            }
        } else if (char === '"' || char === '\'') {
            quote = char;
            hasWord = true;
        } else if (/\s/.test(char)) {
            if (hasWord || current) {
                words.push(current);
            }
            current = '';
            hasWord = false;
        } else {
            current += char;
        }
    }
    if (hasWord || current) {
        words.push(current);
    }
    return words;
}

function isAssignment(word: string | undefined): boolean {
    return !!word && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

function basename(path: string): string {
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] ?? path;
}

function scriptBaseName(path: string): string {
    const base = basename(path);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
}

function clip(name: string): string {
    return name.length > AUTO_NAME_MAX_LENGTH ? `${name.slice(0, AUTO_NAME_MAX_LENGTH - 1)}…` : name;
}
