import * as assert from 'assert';
import { displayCommandLine, maskCredentials } from './console-mask.js';

describe('git console credential masking', () => {

    it('masks passwords and tokens in URLs', () => {
        assert.strictEqual(maskCredentials('push https://user:s3cret@github.com/a/b.git main'), 'push https://user:***@github.com/a/b.git main');
        assert.strictEqual(maskCredentials('https://ghp_abcdefghijklmnop@github.com/x'), 'https://***@github.com/x');
        assert.strictEqual(maskCredentials('To https://oauth2:glpat-xyz@gitlab.com/x.git'), 'To https://oauth2:***@gitlab.com/x.git');
        assert.strictEqual(maskCredentials('ssh://git@host/x.git and git@github.com:a/b'), 'ssh://git@host/x.git and git@github.com:a/b');
        assert.strictEqual(maskCredentials('no urls here'), 'no urls here');
    });

    it('builds a readable command line', () => {
        assert.strictEqual(displayCommandLine(['commit', '-m', 'two words']), "git commit -m 'two words'");
        assert.strictEqual(displayCommandLine(['push', 'https://u:p@h/x', 'main']), 'git push https://u:***@h/x main');
    });
});
