import * as assert from 'assert';
import {
    detectPackageRunner, discoverScripts, isLongRunning, parseCargoToml, parseComposerScripts, parseDenoTasks, parseJustfile,
    parseMakefileTargets, parsePackageJsonScripts, parseVscodeTasks, quoteArg, resolveCwd, runScriptCommand, stripJsonComments
} from './script-discovery.js';

const ROOT = '/work/shop';

describe('terminal script discovery', () => {

    it('detects the package runner from packageManager and lock files', () => {
        assert.strictEqual(detectPackageRunner(new Set(['package.json'])), 'npm');
        assert.strictEqual(detectPackageRunner(new Set(['yarn.lock'])), 'yarn');
        assert.strictEqual(detectPackageRunner(new Set(['pnpm-lock.yaml'])), 'pnpm');
        assert.strictEqual(detectPackageRunner(new Set(['bun.lockb'])), 'bun');
        assert.strictEqual(detectPackageRunner(new Set(['bun.lock', 'yarn.lock'])), 'bun');
        assert.strictEqual(detectPackageRunner(new Set(['yarn.lock']), '{"packageManager":"pnpm@9.1.0"}'), 'pnpm');
        assert.strictEqual(detectPackageRunner(new Set(['yarn.lock']), 'not json'), 'yarn');
    });

    it('builds runner command lines', () => {
        assert.strictEqual(runScriptCommand('npm', 'dev'), 'npm run dev');
        assert.strictEqual(runScriptCommand('yarn', 'dev'), 'yarn dev');
        assert.strictEqual(runScriptCommand('yarn', 'install'), 'yarn run install');
        assert.strictEqual(runScriptCommand('pnpm', 'build:prod'), 'pnpm build:prod');
        assert.strictEqual(runScriptCommand('bun', 'test'), 'bun run test');
        assert.strictEqual(quoteArg('my script'), '"my script"');
        assert.strictEqual(quoteArg('a$b'), '"a\\$b"');
    });

    it('parses package.json scripts without lifecycle hooks', () => {
        const json = JSON.stringify({
            scripts: {
                dev: 'vite', build: 'vite build', prebuild: 'rimraf dist', test: 'vitest run', 'test:watch': 'vitest',
                postinstall: 'husky', prepare: 'husky install', lint: 'eslint .', 'preview': 'vite preview', bad: 42
            }
        });
        const scripts = parsePackageJsonScripts(json, 'yarn', ROOT);
        assert.deepStrictEqual(scripts.map(s => [s.name, s.command, s.longRunning]), [
            ['dev', 'yarn dev', true],
            ['build', 'yarn build', false],
            ['test', 'yarn test', false],
            ['test:watch', 'yarn test:watch', true],
            ['lint', 'yarn lint', false],
            ['preview', 'yarn preview', true]
        ]);
        assert.strictEqual(scripts[0].id, 'npm:package.json:dev');
        assert.strictEqual(scripts[0].cwd, ROOT);
        assert.strictEqual(scripts[0].source, 'npm');
        assert.deepStrictEqual(parsePackageJsonScripts('{', 'npm', ROOT), []);
        assert.deepStrictEqual(parsePackageJsonScripts('{"name":"x"}', 'npm', ROOT), []);
    });

    it('guesses long-running scripts', () => {
        const long: Array<[string, string]> = [
            ['dev', 'anything'], ['start', 'node server.js'], ['serve', 'x'], ['dev:api', 'x'], ['css-watch', 'x'],
            ['web', 'next dev'], ['web', 'nodemon src/index.js'], ['web', 'tsc -w -p .'], ['web', 'tsc --watch'],
            ['web', 'webpack serve --mode development'], ['web', 'ng serve'], ['web', 'react-scripts start'],
            ['web', 'vite --port 3000'], ['web', 'vite'], ['t', 'vitest'], ['t', 'jest --watch'], ['up', 'docker compose up'],
            ['api', 'uvicorn app:main --reload'], ['api', 'python manage.py runserver'], ['site', 'astro dev']
        ];
        for (const [name, command] of long) {
            assert.strictEqual(isLongRunning(name, command), true, `${name}: ${command}`);
        }
        const short: Array<[string, string]> = [
            ['build', 'vite build'], ['build:dev', 'webpack --mode development'], ['test', 'vitest run'], ['test', 'jest'],
            ['lint', 'eslint .'], ['up', 'docker compose up -d'], ['build', 'next build'], ['ws', 'npm -w pkg run build'], ['b', 'parcel build x']
        ];
        for (const [name, command] of short) {
            assert.strictEqual(isLongRunning(name, command), false, `${name}: ${command}`);
        }
    });

    it('parses Makefile targets', () => {
        const makefile = [
            '# Build helpers',
            'SHELL := /bin/bash',
            'CC = gcc',
            'OBJ = $(SRC:.c=.o)',
            'BIN ::= out',
            '.PHONY: all build test serve dist.zip',
            '.DEFAULT_GOAL := all',
            '',
            'all: build test ## everything',
            'build: $(OBJ)',
            '\t$(CC) -o app $(OBJ)',
            'test:: build',
            '\t./run-tests \\',
            '\t  --fast',
            'serve:',
            '\tpython -m http.server',
            'debug: CFLAGS += -g',
            '%.o: %.c',
            '\t$(CC) -c $<',
            'main.o: main.c',
            'dist.zip: build',
            '_internal:',
            'build/out: x',
            'define TEMPLATE',
            'fake: target',
            'endef',
            'ifeq ($(OS),Windows_NT)',
            'clean lint:',
            'endif'
        ].join('\n');
        const targets = parseMakefileTargets(makefile, ROOT);
        assert.deepStrictEqual(targets.map(t => t.name), ['all', 'build', 'test', 'serve', 'dist.zip', 'clean', 'lint']);
        assert.strictEqual(targets[0].command, 'make all');
        assert.strictEqual(targets[0].id, 'make:Makefile:all');
        assert.strictEqual(targets.find(t => t.name === 'serve')?.longRunning, true);
    });

    it('strips JSONC comments and trailing commas', () => {
        const text = '{\n // comment\n "a": "http://x", /* block */ "b": [1, 2, /* c */ ],\n "c": "q\\"//",\n}';
        assert.deepStrictEqual(JSON.parse(stripJsonComments(text)), { a: 'http://x', b: [1, 2], c: 'q"//' });
    });

    it('parses .vscode/tasks.json shell and process tasks', () => {
        const tasks = `{
            // VS Code tasks
            "version": "2.0.0",
            "tasks": [
                { "label": "build", "type": "shell", "command": "make", "args": ["all", "OUT=my dir"], },
                { "label": "watch", "type": "shell", "command": "tsc", "args": ["-w"], "isBackground": true },
                { "label": "run", "type": "process", "command": "\${workspaceFolder}/bin/my tool", "options": { "cwd": "packages/api" },
                  "osx": { "args": ["--mac"] } },
                { "label": "npm-task", "type": "npm", "script": "dev" },
                { "label": "compound", "dependsOn": ["build", "watch"] },
                { "label": "server", "command": { "value": "node" }, "args": [{ "value": "srv.js", "quoting": "escape" }] },
                { "type": "shell", "command": "echo no label" },
            ],
        }`;
        const scripts = parseVscodeTasks(tasks, ROOT, 'darwin');
        assert.deepStrictEqual(scripts.map(s => [s.name, s.command, s.cwd, s.longRunning]), [
            ['build', 'make all "OUT=my dir"', ROOT, false],
            ['watch', 'tsc -w', ROOT, true],
            ['run', `"${ROOT}/bin/my tool" --mac`, `${ROOT}/packages/api`, false],
            ['server', 'node srv.js', ROOT, true]
        ]);
        assert.strictEqual(scripts[0].id, 'vscode-task:.vscode/tasks.json:build');
        assert.deepStrictEqual(parseVscodeTasks('{ broken', ROOT, 'linux'), []);
    });

    it('resolves task cwds', () => {
        assert.strictEqual(resolveCwd('/a/b', undefined), '/a/b');
        assert.strictEqual(resolveCwd('/a/b', './c/'), '/a/b/c');
        assert.strictEqual(resolveCwd('/a/b', '/abs'), '/abs');
        assert.strictEqual(resolveCwd('C:\\w', 'sub'), 'C:\\w\\sub');
    });

    it('parses composer.json scripts without event hooks', () => {
        const json = JSON.stringify({ scripts: { test: 'phpunit', 'post-install-cmd': ['@php x'], serve: ['php -S localhost:8000'], 'cs-fix': 'php-cs-fixer fix' } });
        assert.deepStrictEqual(parseComposerScripts(json, ROOT).map(s => [s.name, s.command, s.longRunning]), [
            ['test', 'composer run-script test', false],
            ['serve', 'composer run-script serve', true],
            ['cs-fix', 'composer run-script cs-fix', false]
        ]);
    });

    it('parses Cargo.toml', () => {
        assert.deepStrictEqual(parseCargoToml('[package]\nname = "x"\n[dependencies]\n', ROOT).map(s => s.command), ['cargo run', 'cargo build', 'cargo test']);
        assert.deepStrictEqual(parseCargoToml('[workspace]\nmembers = ["a"]\n', ROOT).map(s => s.command), ['cargo build', 'cargo test']);
        assert.deepStrictEqual(parseCargoToml('[dependencies]\n', ROOT), []);
        assert.strictEqual(parseCargoToml('[package]\n', ROOT)[0].id, 'cargo:Cargo.toml:run');
    });

    it('parses deno tasks', () => {
        const json = '{ // deno\n "tasks": { "dev": "deno run --watch main.ts", "check": { "command": "deno check .", "description": "x" }, "bad": 1, } }';
        assert.deepStrictEqual(parseDenoTasks(json, ROOT, 'deno.jsonc').map(s => [s.id, s.command, s.longRunning]), [
            ['deno:deno.jsonc:dev', 'deno task dev', true],
            ['deno:deno.jsonc:check', 'deno task check', false]
        ]);
    });

    it('parses justfile recipes', () => {
        const justfile = [
            'set shell := ["bash", "-c"]',
            'version := "1.0"',
            'alias b := build',
            '',
            '# default recipe',
            'default: build',
            '',
            '@build mode="debug":',
            '    cargo build',
            '[private]',
            'helper:',
            '    echo',
            '_hidden:',
            'deploy target:',
            '    ./deploy {{target}}',
            'test *args:',
            '    cargo test {{args}}',
            'serve port="8080": build',
            'default:'
        ].join('\n');
        assert.deepStrictEqual(parseJustfile(justfile, ROOT).map(s => [s.name, s.command, s.longRunning]), [
            ['default', 'just default', false],
            ['build', 'just build', false],
            ['test', 'just test', false],
            ['serve', 'just serve', true]
        ]);
    });

    it('discovers all sources of a root in order', () => {
        const scripts = discoverScripts({
            root: ROOT,
            platform: 'linux',
            rootFiles: new Set(['package.json', 'pnpm-lock.yaml', 'makefile', 'Makefile', 'Cargo.toml', 'justfile']),
            contents: new Map([
                ['package.json', '{"scripts":{"dev":"vite"}}'],
                ['makefile', 'lower:\n'],
                ['Makefile', 'upper:\n'],
                ['Cargo.toml', '[package]\n'],
                ['justfile', 'fmt:\n  cargo fmt\n']
            ])
        });
        assert.deepStrictEqual(scripts.map(s => s.id), [
            'npm:package.json:dev', 'make:makefile:lower', 'cargo:Cargo.toml:run', 'cargo:Cargo.toml:build', 'cargo:Cargo.toml:test', 'just:justfile:fmt'
        ]);
        assert.strictEqual(scripts[0].command, 'pnpm dev');
    });
});
