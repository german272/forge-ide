import * as assert from 'assert';
import { execFile } from 'child_process';
import { AskpassServer, isSecretPrompt } from './askpass.js';

function runScript(script: string, env: Readonly<Record<string, string>>, prompt: string): Promise<{ code: number; stdout: string }> {
    return new Promise(resolve => {
        execFile(script, [prompt], { env: { ...process.env, ...env } }, (error, stdout) => {
            resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout });
        });
    });
}

describe('git askpass', function (): void {
    this.timeout(10_000);

    const server = new AskpassServer(process.execPath, 2000);
    after(() => server.dispose());

    it('round-trips a prompt to the prompter and prints the answer', async () => {
        const prompts: string[] = [];
        const notified: [string, boolean][] = [];
        const session = await server.createSession(async prompt => {
            prompts.push(prompt);
            return prompt.startsWith('Username') ? 'alice' : 's3cret';
        }, (prompt, answered) => notified.push([prompt, answered]));
        const user = await runScript(server.scriptPath!, session.env, "Username for 'https://example.com': ");
        const password = await runScript(server.scriptPath!, session.env, "Password for 'https://alice@example.com': ");
        session.dispose();
        assert.deepStrictEqual(user, { code: 0, stdout: 'alice\n' });
        assert.deepStrictEqual(password, { code: 0, stdout: 's3cret\n' });
        assert.strictEqual(prompts.length, 2);
        assert.deepStrictEqual(notified.map(n => n[1]), [true, true]);
        assert.strictEqual(session.cancelled, false);
        assert.ok(session.env.GIT_ASKPASS && session.env.SSH_ASKPASS && session.env.SSH_ASKPASS_REQUIRE === 'force');
    });

    it('cancel → empty answer, non-zero exit, session cancelled', async () => {
        const session = await server.createSession(async () => undefined);
        const result = await runScript(server.scriptPath!, session.env, 'Password: ');
        assert.notStrictEqual(result.code, 0);
        assert.strictEqual(result.stdout, '');
        assert.strictEqual(session.cancelled, true);
        session.dispose();
    });

    it('background sessions and unknown tokens never prompt', async () => {
        const session = await server.createSession(undefined);
        const result = await runScript(server.scriptPath!, session.env, 'Password: ');
        assert.notStrictEqual(result.code, 0);
        assert.strictEqual(session.cancelled, true);
        session.dispose();
        const stale = await runScript(server.scriptPath!, session.env, 'Password: ');
        assert.notStrictEqual(stale.code, 0);
    });

    it('detects secret prompts', () => {
        assert.ok(isSecretPrompt("Password for 'https://u@h': "));
        assert.ok(isSecretPrompt("Enter passphrase for key '/Users/x/.ssh/id_ed25519': "));
        assert.ok(!isSecretPrompt("Username for 'https://h': "));
    });
});
