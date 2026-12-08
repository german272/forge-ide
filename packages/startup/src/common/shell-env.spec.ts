import * as assert from 'node:assert';
import {
    defaultShell, mergePath, parsePathsFile, parseShellEnvCache, parseShellEnvOutput, provisionalPath, serializeShellEnvCache,
    SHELL_ENV_DELIMITER
} from './shell-env.js';

describe('shell-env', () => {

    describe('parseShellEnvOutput', () => {
        it('reads the variables between the delimiters and ignores rc-file noise around them', () => {
            const stdout = `Welcome!\n${SHELL_ENV_DELIMITER}PATH=/opt/homebrew/bin:/usr/bin\nFOO=a=b\n${SHELL_ENV_DELIMITER}bye`;
            assert.deepStrictEqual(parseShellEnvOutput(stdout), { PATH: '/opt/homebrew/bin:/usr/bin', FOO: 'a=b' });
        });

        it('strips ANSI escapes printed by prompts', () => {
            const stdout = `${SHELL_ENV_DELIMITER}\u001B[32mPATH=/usr/bin\u001B[0m\n${SHELL_ENV_DELIMITER}`;
            assert.strictEqual(parseShellEnvOutput(stdout)?.PATH, '/usr/bin');
        });

        it('returns undefined without both delimiters', () => {
            assert.strictEqual(parseShellEnvOutput('PATH=/usr/bin'), undefined);
            assert.strictEqual(parseShellEnvOutput(`${SHELL_ENV_DELIMITER}PATH=/usr/bin`), undefined);
        });
    });

    describe('cache file', () => {
        it('round-trips', () => {
            const text = serializeShellEnvCache('/bin/zsh', '/opt/homebrew/bin:/usr/bin', 42);
            assert.deepStrictEqual(parseShellEnvCache(text, '/bin/zsh'), {
                version: 1, shell: '/bin/zsh', path: '/opt/homebrew/bin:/usr/bin', updatedAt: 42
            });
        });

        it('ignores a cache of another shell, another version, an empty PATH or broken JSON', () => {
            assert.strictEqual(parseShellEnvCache(serializeShellEnvCache('/bin/bash', '/usr/bin', 1), '/bin/zsh'), undefined);
            assert.strictEqual(parseShellEnvCache(JSON.stringify({ version: 2, shell: '/bin/zsh', path: '/usr/bin' }), '/bin/zsh'), undefined);
            assert.strictEqual(parseShellEnvCache(serializeShellEnvCache('/bin/zsh', ' : ', 1), '/bin/zsh'), undefined);
            assert.strictEqual(parseShellEnvCache('{', '/bin/zsh'), undefined);
            assert.strictEqual(parseShellEnvCache('null', '/bin/zsh'), undefined);
            assert.strictEqual(parseShellEnvCache(undefined, '/bin/zsh'), undefined);
        });
    });

    describe('mergePath', () => {
        it('keeps the primary order and appends entries only the inherited PATH has', () => {
            assert.strictEqual(mergePath('/a:/b:/c', '/venv/bin:/b:/usr/bin'), '/a:/b:/c:/venv/bin:/usr/bin');
        });

        it('drops empty entries and duplicates', () => {
            assert.strictEqual(mergePath('/a::/a:', undefined), '/a');
            assert.strictEqual(mergePath(undefined, '/x'), '/x');
        });
    });

    describe('provisionalPath', () => {
        it('puts existing user tool folders first, then /etc/paths and /etc/paths.d, then the inherited PATH', () => {
            const existing = new Set(['/opt/homebrew/bin', '/Users/me/.cargo/bin']);
            const result = provisionalPath({
                homeDir: '/Users/me/',
                etcPaths: '/usr/local/bin\n/usr/bin\n/bin\n/usr/sbin\n/sbin\n',
                etcPathsD: ['/Library/Apple/usr/bin\n', '# comment\n/Applications/Tool.app/bin'],
                inheritedPath: '/usr/bin:/bin:/custom',
                isDirectory: dir => existing.has(dir)
            });
            assert.strictEqual(result, '/opt/homebrew/bin:/Users/me/.cargo/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
                + ':/Library/Apple/usr/bin:/Applications/Tool.app/bin:/custom');
        });

        it('falls back to the inherited PATH when nothing is known', () => {
            assert.strictEqual(provisionalPath({
                homeDir: '/h', etcPaths: undefined, etcPathsD: [], inheritedPath: '/usr/bin:/bin', isDirectory: () => false
            }), '/usr/bin:/bin');
        });
    });

    it('parsePathsFile skips blanks and comments', () => {
        assert.deepStrictEqual(parsePathsFile(' /a \n\n# x\n/b'), ['/a', '/b']);
    });

    it('defaultShell prefers the passwd entry, then $SHELL, then zsh', () => {
        assert.strictEqual(defaultShell('/opt/homebrew/bin/fish', { SHELL: '/bin/bash' }), '/opt/homebrew/bin/fish');
        assert.strictEqual(defaultShell(undefined, { SHELL: '/bin/bash' }), '/bin/bash');
        assert.strictEqual(defaultShell('', {}), '/bin/zsh');
    });
});
