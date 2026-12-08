import * as assert from 'assert';
import { detectProfiles, hasShellIntegration, resolveProfile, shellKindOf } from './shell-profiles.js';

function existsIn(paths: string[]): (path: string) => boolean {
    const set = new Set(paths);
    return path => set.has(path);
}

describe('terminal shell profiles', () => {

    it('detects shell kinds by path', () => {
        assert.strictEqual(shellKindOf('/bin/zsh'), 'zsh');
        assert.strictEqual(shellKindOf('/opt/homebrew/bin/fish'), 'fish');
        assert.strictEqual(shellKindOf('/usr/local/bin/pwsh'), 'pwsh');
        assert.strictEqual(shellKindOf('/usr/local/bin/pwsh-preview'), 'pwsh');
        assert.strictEqual(shellKindOf('C:\\Program Files\\Git\\bin\\bash.exe'), 'git-bash');
        assert.strictEqual(shellKindOf('C:\\Windows\\System32\\bash.exe'), 'bash');
        assert.strictEqual(shellKindOf('C:\\Windows\\System32\\cmd.exe'), 'cmd');
        assert.strictEqual(shellKindOf('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), 'powershell');
        assert.strictEqual(shellKindOf('/usr/bin/nu'), 'other');
        assert.ok(hasShellIntegration('zsh') && hasShellIntegration('git-bash') && !hasShellIntegration('cmd'));
    });

    it('uses $SHELL as the default on macOS and adds other shells', () => {
        const profiles = detectProfiles({
            platform: 'darwin',
            env: { SHELL: '/bin/zsh' },
            etcShells: ['# comment', '/bin/bash', '/bin/zsh', '/opt/homebrew/bin/fish'],
            exists: existsIn(['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/pwsh'])
        });
        assert.deepStrictEqual(profiles.map(p => [p.id, p.path, p.isDefault]), [
            ['zsh', '/bin/zsh', true],
            ['bash', '/bin/bash', false],
            ['fish', '/opt/homebrew/bin/fish', false],
            ['pwsh', '/usr/local/bin/pwsh', false]
        ]);
        assert.deepStrictEqual(profiles[0].args, ['-l']);
        assert.deepStrictEqual(profiles[3].args, ['-NoLogo']);
    });

    it('keeps an unknown $SHELL as the default profile on Linux', () => {
        const profiles = detectProfiles({
            platform: 'linux',
            env: { SHELL: '/usr/bin/nu' },
            etcShells: [],
            exists: existsIn(['/usr/bin/bash'])
        });
        assert.deepStrictEqual(profiles.map(p => [p.id, p.path, p.isDefault]), [
            ['default', '/usr/bin/nu', true],
            ['bash', '/usr/bin/bash', false]
        ]);
        assert.deepStrictEqual(profiles[1].args, []);
    });

    it('falls back to zsh / bash / sh without $SHELL', () => {
        assert.strictEqual(detectProfiles({ platform: 'linux', env: {}, etcShells: [], exists: existsIn(['/bin/bash']) })[0].id, 'bash');
        assert.deepStrictEqual(detectProfiles({ platform: 'linux', env: {}, etcShells: [], exists: existsIn([]) }).map(p => p.path), ['/bin/sh']);
    });

    it('prefers pwsh 7, then Windows PowerShell, then cmd on Windows', () => {
        const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
        const all = detectProfiles({
            platform: 'win32', env, etcShells: [],
            exists: existsIn([
                'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
                'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
                'C:\\Windows\\System32\\cmd.exe',
                'C:\\Program Files\\Git\\bin\\bash.exe',
                'C:\\Windows\\System32\\wsl.exe'
            ])
        });
        assert.deepStrictEqual(all.map(p => [p.id, p.isDefault]), [
            ['pwsh', true], ['powershell', false], ['cmd', false], ['git-bash', false], ['wsl', false]
        ]);
        assert.deepStrictEqual(all.find(p => p.id === 'git-bash')?.args, ['--login', '-i']);

        const old = detectProfiles({
            platform: 'win32', env, etcShells: [],
            exists: existsIn(['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Windows\\System32\\cmd.exe'])
        });
        assert.strictEqual(old[0].id, 'powershell');
        assert.strictEqual(detectProfiles({ platform: 'win32', env, etcShells: [], exists: existsIn([]) })[0].id, 'cmd');
    });

    it('resolves a profile by id, by path, or falls back to the default', () => {
        const profiles = detectProfiles({ platform: 'darwin', env: { SHELL: '/bin/zsh' }, etcShells: [], exists: existsIn(['/bin/zsh', '/bin/bash']) });
        assert.strictEqual(resolveProfile(profiles, undefined, 'darwin')?.id, 'zsh');
        assert.strictEqual(resolveProfile(profiles, 'bash', 'darwin')?.path, '/bin/bash');
        assert.strictEqual(resolveProfile(profiles, '/bin/bash', 'darwin')?.id, 'bash');
        assert.strictEqual(resolveProfile(profiles, 'missing', 'darwin')?.id, 'zsh');
        const custom = resolveProfile(profiles, '/usr/local/bin/fish', 'darwin');
        assert.deepStrictEqual([custom?.id, custom?.label, custom?.args, custom?.isDefault], ['/usr/local/bin/fish', 'fish', ['-l'], false]);
    });
});
