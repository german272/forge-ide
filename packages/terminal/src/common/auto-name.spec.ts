import * as assert from 'assert';
import { autoNameFromCommand, autoTabName, shellDisplayName, splitWords } from './auto-name.js';

describe('terminal auto names', () => {

    it('names package manager scripts after the script', () => {
        assert.strictEqual(autoNameFromCommand('npm run dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('npm run-script build -- --watch'), 'build');
        assert.strictEqual(autoNameFromCommand('yarn dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('yarn run lint'), 'lint');
        assert.strictEqual(autoNameFromCommand('pnpm run build'), 'build');
        assert.strictEqual(autoNameFromCommand('pnpm --filter web dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('npm -w api run dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('bun run dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('bun server.ts'), 'server');
        assert.strictEqual(autoNameFromCommand('npm test'), 'test');
        assert.strictEqual(autoNameFromCommand('npm t'), 'test');
        assert.strictEqual(autoNameFromCommand('npm start'), 'start');
        assert.strictEqual(autoNameFromCommand('npm install'), 'install');
        assert.strictEqual(autoNameFromCommand('npm'), 'npm');
        assert.strictEqual(autoNameFromCommand('npx vite'), 'vite');
        assert.strictEqual(autoNameFromCommand('pnpm exec tsc -w'), 'tsc');
    });

    it('names task runners and tools after their target or subcommand', () => {
        assert.strictEqual(autoNameFromCommand('make test'), 'test');
        assert.strictEqual(autoNameFromCommand('make -j8 build VERBOSE=1'), 'build');
        assert.strictEqual(autoNameFromCommand('make'), 'make');
        assert.strictEqual(autoNameFromCommand('just fmt'), 'fmt');
        assert.strictEqual(autoNameFromCommand('./gradlew build'), 'build');
        assert.strictEqual(autoNameFromCommand('cargo run --release'), 'run');
        assert.strictEqual(autoNameFromCommand('go test ./...'), 'test');
        assert.strictEqual(autoNameFromCommand('composer run-script serve'), 'serve');
        assert.strictEqual(autoNameFromCommand('deno task dev'), 'dev');
        assert.strictEqual(autoNameFromCommand('docker compose up -d'), 'compose up');
    });

    it('names interpreters after the script or module', () => {
        assert.strictEqual(autoNameFromCommand('python manage.py runserver 0.0.0.0:8000'), 'runserver');
        assert.strictEqual(autoNameFromCommand('python3 -m http.server 8000'), 'http.server');
        assert.strictEqual(autoNameFromCommand('node server.js'), 'server');
        assert.strictEqual(autoNameFromCommand('php artisan serve'), 'serve');
        assert.strictEqual(autoNameFromCommand('node'), 'node');
    });

    it('falls back to the program name, skipping env assignments and wrappers', () => {
        assert.strictEqual(autoNameFromCommand('vim notes.txt'), 'vim');
        assert.strictEqual(autoNameFromCommand('FOO=1 BAR=2 sudo htop'), 'htop');
        assert.strictEqual(autoNameFromCommand('/usr/local/bin/redis-server --port 7000'), 'redis-server');
        assert.strictEqual(autoNameFromCommand('git status && npm test'), 'git');
        assert.strictEqual(autoNameFromCommand('C:\\tools\\rg.exe foo'), 'rg');
        assert.strictEqual(autoNameFromCommand('   '), undefined);
        assert.strictEqual(autoNameFromCommand(undefined), undefined);
        assert.strictEqual(autoNameFromCommand('FOO=1'), undefined);
    });

    it('cuts very long names', () => {
        const name = autoNameFromCommand('npm run a-very-long-script-name-that-goes-on-and-on');
        assert.ok(name && name.length <= 24 && name.endsWith('…'));
    });

    it('derives shell display names', () => {
        assert.strictEqual(shellDisplayName('/bin/zsh'), 'zsh');
        assert.strictEqual(shellDisplayName('-zsh'), 'zsh');
        assert.strictEqual(shellDisplayName('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), 'pwsh');
        assert.strictEqual(shellDisplayName(undefined), 'Terminal');
        assert.strictEqual(autoTabName(undefined, '/bin/bash'), 'bash');
        assert.strictEqual(autoTabName('yarn dev', '/bin/bash'), 'dev');
    });

    it('splits words with quotes', () => {
        assert.deepStrictEqual(splitWords(`echo "a b" 'c d' e`), ['echo', 'a b', 'c d', 'e']);
        assert.deepStrictEqual(splitWords(`x ""`), ['x', '']);
    });
});
