import type { ProjectScript, ProjectScriptSource } from './terminal-protocol.js';

/**
 * Project script discovery (pure: inputs are file contents; the backend reads the files).
 * Only the project root is looked at: package.json, Makefile, .vscode/tasks.json, composer.json,
 * Cargo.toml, deno.json(c), justfile.
 */

/** Root-relative files that define scripts or change how they run (lock files pick the package runner). */
export const SCRIPT_FILES = [
    'package.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'package-lock.json',
    'GNUmakefile', 'makefile', 'Makefile',
    '.vscode/tasks.json',
    'composer.json',
    'Cargo.toml',
    'deno.json', 'deno.jsonc',
    'justfile', 'Justfile', '.justfile'
] as const;

/** Files whose contents are parsed (the rest only matter by existence). */
export const SCRIPT_CONTENT_FILES: ReadonlySet<string> = new Set([
    'package.json', 'GNUmakefile', 'makefile', 'Makefile', '.vscode/tasks.json', 'composer.json',
    'Cargo.toml', 'deno.json', 'deno.jsonc', 'justfile', 'Justfile', '.justfile'
]);

export type PackageRunner = 'npm' | 'yarn' | 'pnpm' | 'bun';

export type ScriptPlatform = 'darwin' | 'linux' | 'win32';

function scriptId(source: ProjectScriptSource, relativeFile: string, name: string): string {
    return `${source}:${relativeFile}:${name}`;
}

/** Quotes a script name for a command line when it has characters a shell would interpret. */
export function quoteArg(value: string): string {
    if (/^[\w@%+=:,./-]+$/.test(value)) {
        return value;
    }
    return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

// ---------------------------------------------------------------------------------------------
// Long-running heuristic

/** First word of a script name (`dev`, `dev:api`, `start-prod`) that means "keeps running". */
const LONG_FIRST_WORD = new Set(['dev', 'develop', 'start', 'serve', 'server', 'watch', 'preview']);
/** A word anywhere in the name (`test:watch`, `css-serve`). */
const LONG_ANY_WORD = new Set(['watch', 'serve']);

const LONG_COMMAND: readonly RegExp[] = [
    /(^|\s)--watch(\s|=|$)/,
    /(^|[\s/])(nodemon|ts-node-dev|tsx\s+watch|webpack-dev-server|live-server|http-server|browser-sync|serve)(\s|$)/,
    /(^|[\s/])vite(?!\s+(build|optimize))(\s|$)/,
    /(^|[\s/])(next|nuxt|nuxi|astro|remix|gatsby|svelte-kit|docusaurus|vuepress|vitepress)\s+(dev|develop|start|preview)/,
    /(^|[\s/])(ng|webpack|vue-cli-service)\s+serve/,
    /(^|[\s/])react-scripts\s+start/,
    /(^|[\s/])storybook\s+dev|start-storybook/,
    /(^|[\s/])parcel(?!\s+build)(\s|$)/,
    /(^|[\s/])vitest(?!\s+(run|bench|list)\b)(?!.*\s--run\b)(\s|$)/,
    /(^|[\s/])jest\s.*--watch/,
    /(^|[\s/])(cargo\s+watch|watchexec|air|reflex|entr)(\s|$)/,
    /(^|[\s/])docker[\s-]compose\s+up(?!.*\s(-d|--detach)(\s|$))/,
    /(^|[\s/])(rails\s+s(erver)?|manage\.py\s+runserver|flask\s+run|uvicorn|gunicorn|php\s+artisan\s+serve|symfony\s+serve|hugo\s+server|jekyll\s+serve|mkdocs\s+serve)(\s|$)/,
    /(^|[\s/])deno\s+run\s.*--watch/,
    /(^|[\s/])tsc\s.*(-w|--watch)(\s|$)/
];

/** Dev / watch / serve style scripts that keep running until stopped. */
export function isLongRunning(name: string, command: string): boolean {
    const words = name.toLowerCase().split(/[:_\-.\s]+/).filter(Boolean);
    if ((words.length > 0 && LONG_FIRST_WORD.has(words[0])) || words.some(word => LONG_ANY_WORD.has(word))) {
        return true;
    }
    return LONG_COMMAND.some(pattern => pattern.test(command));
}

// ---------------------------------------------------------------------------------------------
// JSON with comments

/** Removes `//` and `/* *\/` comments and trailing commas outside of strings (JSONC → JSON). */
export function stripJsonComments(text: string): string {
    let result = '';
    let index = 0;
    const length = text.length;
    while (index < length) {
        const char = text[index];
        if (char === '"') {
            let end = index + 1;
            while (end < length && text[end] !== '"') {
                end += text[end] === '\\' ? 2 : 1;
            }
            result += text.substring(index, end + 1);
            index = end + 1;
        } else if (char === '/' && text[index + 1] === '/') {
            while (index < length && text[index] !== '\n') {
                index++;
            }
        } else if (char === '/' && text[index + 1] === '*') {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? length : end + 2;
        } else if (char === ',') {
            const next = text[skipBlank(text, index + 1)];
            if (next !== '}' && next !== ']') {
                result += char;
            }
            index++;
        } else {
            result += char;
            index++;
        }
    }
    return result;
}

/** Index of the next character that is not whitespace or inside a comment. */
function skipBlank(text: string, from: number): number {
    let index = from;
    while (index < text.length) {
        const char = text[index];
        if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
            index++;
        } else if (char === '/' && text[index + 1] === '/') {
            const end = text.indexOf('\n', index);
            index = end < 0 ? text.length : end + 1;
        } else if (char === '/' && text[index + 1] === '*') {
            const end = text.indexOf('*/', index + 2);
            index = end < 0 ? text.length : end + 2;
        } else {
            break;
        }
    }
    return index;
}

function parseJson(text: string, comments: boolean): unknown {
    try {
        return JSON.parse(comments ? stripJsonComments(text) : text);
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// package.json

const NPM_LIFECYCLE = new Set([
    'preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly', 'prepack', 'postpack',
    'preuninstall', 'uninstall', 'postuninstall', 'dependencies'
]);

const RUNNER_BUILTINS: Record<PackageRunner, ReadonlySet<string>> = {
    npm: new Set(),
    yarn: new Set(['add', 'bin', 'cache', 'config', 'create', 'dlx', 'exec', 'info', 'init', 'install', 'link', 'node', 'pack',
        'patch', 'publish', 'remove', 'run', 'set', 'unlink', 'up', 'upgrade', 'version', 'why', 'workspace', 'workspaces']),
    pnpm: new Set(['add', 'audit', 'bin', 'create', 'dlx', 'exec', 'import', 'info', 'init', 'install', 'link', 'list', 'outdated',
        'pack', 'patch', 'publish', 'remove', 'root', 'run', 'server', 'setup', 'store', 'unlink', 'update', 'why']),
    bun: new Set()
};

/** Package runner: the `packageManager` field of package.json, else the lock file, else npm. */
export function detectPackageRunner(rootFiles: ReadonlySet<string>, packageJson?: string): PackageRunner {
    if (packageJson) {
        const parsed = parseJson(packageJson, false);
        if (isRecord(parsed) && typeof parsed.packageManager === 'string') {
            const name = parsed.packageManager.split('@')[0];
            if (name === 'yarn' || name === 'pnpm' || name === 'bun' || name === 'npm') {
                return name;
            }
        }
    }
    if (rootFiles.has('bun.lockb') || rootFiles.has('bun.lock')) {
        return 'bun';
    }
    if (rootFiles.has('pnpm-lock.yaml')) {
        return 'pnpm';
    }
    if (rootFiles.has('yarn.lock')) {
        return 'yarn';
    }
    return 'npm';
}

export function runScriptCommand(runner: PackageRunner, name: string): string {
    const arg = quoteArg(name);
    switch (runner) {
        case 'npm':
            return `npm run ${arg}`;
        case 'bun':
            return `bun run ${arg}`;
        default:
            return RUNNER_BUILTINS[runner].has(name) ? `${runner} run ${arg}` : `${runner} ${arg}`;
    }
}

export function parsePackageJsonScripts(content: string, runner: PackageRunner, cwd: string, relativeFile = 'package.json'): ProjectScript[] {
    const parsed = parseJson(content, false);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
        return [];
    }
    const scripts = parsed.scripts;
    const names = Object.keys(scripts).filter(name => typeof scripts[name] === 'string');
    const known = new Set(names);
    const result: ProjectScript[] = [];
    for (const name of names) {
        if (NPM_LIFECYCLE.has(name)) {
            continue;
        }
        const hook = /^(pre|post)(.+)$/.exec(name);
        if (hook && (known.has(hook[2]) || NPM_LIFECYCLE.has(hook[2]))) {
            continue;
        }
        const body = scripts[name] as string;
        result.push({
            id: scriptId('npm', relativeFile, name),
            name,
            command: runScriptCommand(runner, name),
            source: 'npm',
            cwd,
            longRunning: isLongRunning(name, body)
        });
    }
    return result;
}

// ---------------------------------------------------------------------------------------------
// Makefile

export function parseMakefileTargets(content: string, cwd: string, relativeFile = 'Makefile'): ProjectScript[] {
    const lines = joinContinuations(content);
    const phony = new Set<string>();
    const targets: string[] = [];
    let inDefine = false;
    for (const line of lines) {
        if (inDefine) {
            if (/^\s*endef\b/.test(line)) {
                inDefine = false;
            }
            continue;
        }
        if (/^\s*define\b/.test(line)) {
            inDefine = true;
            continue;
        }
        if (line.startsWith('\t') || /^\s*(#|$)/.test(line)) {
            continue;
        }
        const clean = line.replace(/\s#.*$/, '');
        // `targets : prerequisites` (also `::`), not `VAR := value` / `VAR ::= value` / `VAR = value`.
        const match = /^([^:=#\t][^:=#]*?)\s*::?(?![:=])(.*)$/.exec(clean);
        if (!match) {
            continue;
        }
        const names = match[1].trim().split(/\s+/);
        const rest = match[2];
        if (names[0] === '.PHONY') {
            rest.trim().split(/\s+/).filter(Boolean).forEach(name => phony.add(name));
            continue;
        }
        // Target-specific variables: `target: VAR = value`.
        if (/^\s*(export\s+|override\s+)?[A-Za-z_][\w.]*\s*(\+|\?|:|::|!)?=/.test(rest)) {
            continue;
        }
        if (/^\s*(ifeq|ifneq|ifdef|ifndef|else|endif|include|-include|sinclude|export|unexport|override|vpath)\b/.test(clean)) {
            continue;
        }
        targets.push(...names);
    }
    const seen = new Set<string>();
    const result: ProjectScript[] = [];
    for (const name of targets) {
        if (seen.has(name) || !isUserTarget(name, phony)) {
            continue;
        }
        seen.add(name);
        result.push({
            id: scriptId('make', relativeFile, name),
            name,
            command: `make ${quoteArg(name)}`,
            source: 'make',
            cwd,
            longRunning: isLongRunning(name, '')
        });
    }
    return result;
}

function isUserTarget(name: string, phony: ReadonlySet<string>): boolean {
    if (name.startsWith('.') || name.startsWith('_') || name.includes('%') || name.includes('$') || name.includes('/')) {
        return false;
    }
    if (!/^[A-Za-z0-9][\w.+-]*$/.test(name)) {
        return false;
    }
    // File targets (main.o, dist.tar.gz) unless declared phony.
    return phony.has(name) || !name.includes('.');
}

function joinContinuations(content: string): string[] {
    const raw = content.replace(/\r\n?/g, '\n').split('\n');
    const lines: string[] = [];
    let current = '';
    for (const line of raw) {
        if (line.endsWith('\\')) {
            current += line.slice(0, -1) + ' ';
            continue;
        }
        lines.push(current + line);
        current = '';
    }
    if (current) {
        lines.push(current);
    }
    return lines;
}

// ---------------------------------------------------------------------------------------------
// .vscode/tasks.json

type TaskArg = string | { readonly value?: unknown };

function argValue(arg: unknown): string | undefined {
    if (typeof arg === 'string') {
        return arg;
    }
    if (isRecord(arg) && (typeof arg.value === 'string' || Array.isArray(arg.value))) {
        return Array.isArray(arg.value) ? arg.value.filter((part): part is string => typeof part === 'string').join(' ') : arg.value as string;
    }
    return undefined;
}

function quoteTaskArg(arg: string): string {
    return /\s/.test(arg) && !/^(["']).*\1$/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function substituteVariables(value: string, root: string): string {
    const base = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
    return value
        .replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}|\$\{cwd\}/g, root)
        .replace(/\$\{workspaceFolderBasename\}/g, base)
        .replace(/\$\{pathSeparator\}|\$\{\/\}/g, root.includes('\\') && !root.includes('/') ? '\\' : '/');
}

function isAbsolutePath(path: string): boolean {
    return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** `root` + relative `path` (`./x`, `x/y`); absolute paths are kept. */
export function resolveCwd(root: string, path: string | undefined): string {
    if (!path || path === '.' || path === './') {
        return root;
    }
    if (isAbsolutePath(path)) {
        return path;
    }
    const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    const relative = path.replace(/^\.[\\/]/, '').replace(/[\\/]+$/, '');
    return `${root.replace(/[\\/]+$/, '')}${separator}${relative}`;
}

export function parseVscodeTasks(content: string, root: string, platform: ScriptPlatform, relativeFile = '.vscode/tasks.json'): ProjectScript[] {
    const parsed = parseJson(content, true);
    if (!isRecord(parsed) || !Array.isArray(parsed.tasks)) {
        return [];
    }
    const platformKey = platform === 'darwin' ? 'osx' : platform === 'win32' ? 'windows' : 'linux';
    const globalOptions = isRecord(parsed.options) ? parsed.options : undefined;
    const seen = new Set<string>();
    const result: ProjectScript[] = [];
    for (const raw of parsed.tasks) {
        if (!isRecord(raw)) {
            continue;
        }
        const override = isRecord(raw[platformKey]) ? raw[platformKey] as Record<string, unknown> : {};
        const task: Record<string, unknown> = { ...raw, ...override };
        const type = typeof task.type === 'string' ? task.type : 'process';
        if (type !== 'shell' && type !== 'process') {
            continue;
        }
        const label = typeof task.label === 'string' ? task.label : typeof task.taskName === 'string' ? task.taskName : undefined;
        const command = argValue(task.command);
        if (!label || !command || seen.has(label)) {
            continue;
        }
        seen.add(label);
        const args = Array.isArray(task.args) ? (task.args as TaskArg[]).map(argValue).filter((arg): arg is string => arg !== undefined) : [];
        const commandText = type === 'process' ? quoteTaskArg(command) : command;
        const line = substituteVariables([commandText, ...args.map(quoteTaskArg)].join(' '), root);
        const options = isRecord(task.options) ? task.options : globalOptions;
        const cwdOption = options && typeof options.cwd === 'string' ? substituteVariables(options.cwd, root) : undefined;
        result.push({
            id: scriptId('vscode-task', relativeFile, label),
            name: label,
            command: line,
            source: 'vscode-task',
            cwd: resolveCwd(root, cwdOption),
            longRunning: task.isBackground === true || isLongRunning(label, line)
        });
    }
    return result;
}

// ---------------------------------------------------------------------------------------------
// composer.json

const COMPOSER_EVENT = /^(pre|post)-[a-z-]+-(cmd|dump|install|update|uninstall|exec)$/;

export function parseComposerScripts(content: string, cwd: string, relativeFile = 'composer.json'): ProjectScript[] {
    const parsed = parseJson(content, false);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
        return [];
    }
    const result: ProjectScript[] = [];
    for (const [name, body] of Object.entries(parsed.scripts)) {
        if (COMPOSER_EVENT.test(name) || (typeof body !== 'string' && !Array.isArray(body))) {
            continue;
        }
        const text = Array.isArray(body) ? body.filter((part): part is string => typeof part === 'string').join(' && ') : body;
        result.push({
            id: scriptId('composer', relativeFile, name),
            name,
            command: `composer run-script ${quoteArg(name)}`,
            source: 'composer',
            cwd,
            longRunning: isLongRunning(name, text)
        });
    }
    return result;
}

// ---------------------------------------------------------------------------------------------
// Cargo.toml

export function parseCargoToml(content: string, cwd: string, relativeFile = 'Cargo.toml'): ProjectScript[] {
    const sections = new Set<string>();
    for (const line of content.split(/\r?\n/)) {
        const match = /^\s*\[\s*([A-Za-z0-9_.-]+)\s*\]\s*(#.*)?$/.exec(line);
        if (match) {
            sections.add(match[1]);
        }
    }
    const hasPackage = sections.has('package');
    if (!hasPackage && !sections.has('workspace')) {
        return [];
    }
    const commands = hasPackage ? ['run', 'build', 'test'] : ['build', 'test'];
    return commands.map(name => ({
        id: scriptId('cargo', relativeFile, name),
        name,
        command: `cargo ${name}`,
        source: 'cargo' as const,
        cwd,
        longRunning: false
    }));
}

// ---------------------------------------------------------------------------------------------
// deno.json

export function parseDenoTasks(content: string, cwd: string, relativeFile = 'deno.json'): ProjectScript[] {
    const parsed = parseJson(content, true);
    if (!isRecord(parsed) || !isRecord(parsed.tasks)) {
        return [];
    }
    const result: ProjectScript[] = [];
    for (const [name, body] of Object.entries(parsed.tasks)) {
        const text = typeof body === 'string' ? body : isRecord(body) && typeof body.command === 'string' ? body.command : undefined;
        if (text === undefined) {
            continue;
        }
        result.push({
            id: scriptId('deno', relativeFile, name),
            name,
            command: `deno task ${quoteArg(name)}`,
            source: 'deno',
            cwd,
            longRunning: isLongRunning(name, text)
        });
    }
    return result;
}

// ---------------------------------------------------------------------------------------------
// justfile

const JUST_KEYWORDS = /^(set|alias|export|import|mod|if|else)\b/;

export function parseJustfile(content: string, cwd: string, relativeFile = 'justfile'): ProjectScript[] {
    const result: ProjectScript[] = [];
    const seen = new Set<string>();
    let privateNext = false;
    for (const line of content.split(/\r?\n/)) {
        if (/^\s/.test(line) || /^(#|$)/.test(line)) {
            continue;
        }
        const attribute = /^\[([^\]]*)\]\s*$/.exec(line);
        if (attribute) {
            if (/(^|,)\s*private\s*(,|$)/.test(attribute[1])) {
                privateNext = true;
            }
            continue;
        }
        if (JUST_KEYWORDS.test(line) || /^[A-Za-z_][\w-]*\s*:=/.test(line)) {
            privateNext = false;
            continue;
        }
        const match = /^@?([A-Za-z_][\w-]*)((?:\s+[^:]+?)?)\s*:(?!=)/.exec(line);
        const isPrivate = privateNext;
        privateNext = false;
        if (!match) {
            continue;
        }
        const name = match[1];
        if (isPrivate || name.startsWith('_') || seen.has(name) || !justParamsOptional(match[2])) {
            continue;
        }
        seen.add(name);
        result.push({
            id: scriptId('just', relativeFile, name),
            name,
            command: `just ${quoteArg(name)}`,
            source: 'just',
            cwd,
            longRunning: isLongRunning(name, '')
        });
    }
    return result;
}

/** All recipe parameters have defaults or are `*variadic`: the recipe runs without arguments. */
function justParamsOptional(params: string): boolean {
    const tokens = params.trim().match(/[*+$]?[A-Za-z_][\w-]*(=("[^"]*"|'[^']*'|\S+))?/g) ?? [];
    return tokens.every(token => token.startsWith('*') || token.includes('='));
}

// ---------------------------------------------------------------------------------------------
// All sources

export interface ScriptSources {
    /** Absolute project root. */
    readonly root: string;
    /** Names of the entries of the root directory (lock files). */
    readonly rootFiles: ReadonlySet<string>;
    /** Contents of the SCRIPT_CONTENT_FILES that exist, by root-relative path. */
    readonly contents: ReadonlyMap<string, string>;
    readonly platform: ScriptPlatform;
}

function firstPresent(contents: ReadonlyMap<string, string>, names: readonly string[]): [string, string] | undefined {
    for (const name of names) {
        const content = contents.get(name);
        if (content !== undefined) {
            return [name, content];
        }
    }
    return undefined;
}

/** All scripts of a project root, in source order: npm, make, tasks.json, composer, cargo, deno, just. */
export function discoverScripts(sources: ScriptSources): ProjectScript[] {
    const { root, contents } = sources;
    const result: ProjectScript[] = [];
    const packageJson = contents.get('package.json');
    if (packageJson !== undefined) {
        result.push(...parsePackageJsonScripts(packageJson, detectPackageRunner(sources.rootFiles, packageJson), root));
    }
    const makefile = firstPresent(contents, ['GNUmakefile', 'makefile', 'Makefile']);
    if (makefile) {
        result.push(...parseMakefileTargets(makefile[1], root, makefile[0]));
    }
    const tasks = contents.get('.vscode/tasks.json');
    if (tasks !== undefined) {
        result.push(...parseVscodeTasks(tasks, root, sources.platform));
    }
    const composer = contents.get('composer.json');
    if (composer !== undefined) {
        result.push(...parseComposerScripts(composer, root));
    }
    const cargo = contents.get('Cargo.toml');
    if (cargo !== undefined) {
        result.push(...parseCargoToml(cargo, root));
    }
    const deno = firstPresent(contents, ['deno.json', 'deno.jsonc']);
    if (deno) {
        result.push(...parseDenoTasks(deno[1], root, deno[0]));
    }
    const justfile = firstPresent(contents, ['justfile', 'Justfile', '.justfile']);
    if (justfile) {
        result.push(...parseJustfile(justfile[1], root, justfile[0]));
    }
    return result;
}
