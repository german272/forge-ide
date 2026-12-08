import * as assert from 'assert';
import { dropText, quoteShellPath, shellQuoteKind } from './shell-quote.js';

describe('terminal shell quoting', () => {

    it('leaves safe paths alone', () => {
        assert.strictEqual(quoteShellPath('/Users/me/app/src', 'posix'), '/Users/me/app/src');
        assert.strictEqual(quoteShellPath('C:\\work\\app', 'powershell'), 'C:\\work\\app');
        assert.strictEqual(quoteShellPath('C:\\work\\app', 'cmd'), 'C:\\work\\app');
    });

    it('quotes POSIX paths with spaces, quotes and specials', () => {
        assert.strictEqual(quoteShellPath('/Users/me/My Project', 'posix'), "'/Users/me/My Project'");
        assert.strictEqual(quoteShellPath("/tmp/it's", 'posix'), "'/tmp/it'\\''s'");
        assert.strictEqual(quoteShellPath('/tmp/$HOME&(x)', 'posix'), "'/tmp/$HOME&(x)'");
        assert.strictEqual(quoteShellPath('/tmp/~x', 'posix'), "'/tmp/~x'");
    });

    it('quotes PowerShell and cmd paths', () => {
        assert.strictEqual(quoteShellPath("C:\\My Docs\\it's", 'powershell'), "'C:\\My Docs\\it''s'");
        assert.strictEqual(quoteShellPath('C:\\a&b', 'cmd'), '"C:\\a&b"');
    });

    it('picks the quoting style from the shell', () => {
        assert.strictEqual(shellQuoteKind('/bin/zsh', false), 'posix');
        assert.strictEqual(shellQuoteKind(undefined, false), 'posix');
        assert.strictEqual(shellQuoteKind('C:\\Windows\\System32\\cmd.exe', true), 'cmd');
        assert.strictEqual(shellQuoteKind('pwsh', true), 'powershell');
        assert.strictEqual(shellQuoteKind('/usr/local/bin/pwsh', false), 'powershell');
        assert.strictEqual(shellQuoteKind(undefined, true), 'powershell');
        assert.strictEqual(shellQuoteKind('C:\\Program Files\\Git\\bin\\bash.exe', true), 'posix');
    });

    it('builds the inserted text', () => {
        assert.strictEqual(dropText(['/a', '/b c'], 'posix'), "/a '/b c' ");
        assert.strictEqual(dropText([], 'posix'), '');
        assert.strictEqual(dropText([''], 'posix'), '');
    });
});
