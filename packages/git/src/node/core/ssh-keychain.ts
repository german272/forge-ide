/**
 * SSH key passphrases are remembered between network commands: ssh adds the unlocked key to the
 * ssh-agent and (Apple's OpenSSH) stores the passphrase in the macOS Keychain, so the next fetch reads it
 * from there instead of asking again. Other ssh builds skip UseKeychain (IgnoreUnknown) and keep only the
 * agent. The user's own ssh setup always wins: nothing is set when GIT_SSH / GIT_SSH_COMMAND or
 * core.sshCommand is configured.
 */

export const SSH_KEYCHAIN_COMMAND = 'ssh -o AddKeysToAgent=yes -o IgnoreUnknown=UseKeychain -o UseKeychain=yes';

/** Environment for a network git command; `configuredSshCommand` is `git config core.sshCommand` (empty if unset). */
export function sshKeychainEnv(processEnv: Readonly<Record<string, string | undefined>>, configuredSshCommand: string): Record<string, string> {
    if (processEnv.GIT_SSH_COMMAND || processEnv.GIT_SSH || configuredSshCommand.trim().length > 0) {
        return {};
    }
    return { GIT_SSH_COMMAND: SSH_KEYCHAIN_COMMAND };
}
