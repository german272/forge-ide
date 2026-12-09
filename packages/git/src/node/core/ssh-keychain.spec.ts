import * as assert from 'assert';
import { SSH_KEYCHAIN_COMMAND, sshKeychainEnv } from './ssh-keychain.js';

describe('sshKeychainEnv', () => {

    it('makes ssh remember passphrases when nothing is configured', () => {
        assert.deepStrictEqual(sshKeychainEnv({}, ''), { GIT_SSH_COMMAND: SSH_KEYCHAIN_COMMAND });
        assert.deepStrictEqual(sshKeychainEnv({ GIT_SSH_COMMAND: '' }, '  \n'), { GIT_SSH_COMMAND: SSH_KEYCHAIN_COMMAND });
    });

    it('keeps the user ssh command from the environment or core.sshCommand', () => {
        assert.deepStrictEqual(sshKeychainEnv({ GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work' }, ''), {});
        assert.deepStrictEqual(sshKeychainEnv({ GIT_SSH: '/usr/local/bin/plink' }, ''), {});
        assert.deepStrictEqual(sshKeychainEnv({}, 'ssh -i ~/.ssh/work\n'), {});
    });

    it('puts IgnoreUnknown before UseKeychain so non-Apple ssh accepts the command', () => {
        assert.ok(SSH_KEYCHAIN_COMMAND.indexOf('IgnoreUnknown=UseKeychain') < SSH_KEYCHAIN_COMMAND.indexOf('UseKeychain=yes'));
    });
});
