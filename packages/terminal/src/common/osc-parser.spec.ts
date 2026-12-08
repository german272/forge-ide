import * as assert from 'assert';
import { OscParser, ParsedShellEvent, parseFileUrl, unescapeValue } from './osc-parser.js';

const OSC = '\x1b]';
const BEL = '\x07';
const ST = '\x1b\\';

/** Feeds the text in pieces of `size` characters and collects the events. */
function feedIn(text: string, size: number, parser = new OscParser()): ParsedShellEvent[] {
    const events: ParsedShellEvent[] = [];
    for (let index = 0; index < text.length; index += size) {
        events.push(...parser.feed(text.substring(index, index + size)));
    }
    return events;
}

const session =
    'Last login: today\r\n' +
    `${OSC}7;file://mac.local/Users/me/my%20project${BEL}` +
    `${OSC}133;A${BEL}\x1b[1;32m~/my project\x1b[0m $ ${OSC}133;B${BEL}` +
    'npm run dev\r\n' +
    `${OSC}633;E;npm run dev\\x3b echo \\\\ok${BEL}${OSC}133;C${BEL}` +
    'ready on http://localhost:3000\r\n\x1b[31merror\x1b[0m\r\n' +
    `${OSC}133;D;130${ST}` +
    `${OSC}7;file://mac.local/Users/me/my%20project${BEL}` +
    `${OSC}133;A${BEL}$ ${OSC}133;B${BEL}`;

const expected: ParsedShellEvent[] = [
    { kind: 'cwd', cwd: '/Users/me/my project' },
    { kind: 'prompt' },
    { kind: 'commandStarted', command: 'npm run dev; echo \\ok' },
    { kind: 'commandFinished', exitCode: 130 },
    { kind: 'prompt' }
];

describe('terminal OSC parser', () => {

    it('parses a whole shell session', () => {
        assert.deepStrictEqual(new OscParser().feed(session), expected);
    });

    it('handles sequences split at every possible position', () => {
        for (const size of [1, 2, 3, 5, 7, 11, 64]) {
            assert.deepStrictEqual(feedIn(session, size), expected, `chunk size ${size}`);
        }
        for (let cut = 1; cut < session.length; cut++) {
            const parser = new OscParser();
            const events = [...parser.feed(session.substring(0, cut)), ...parser.feed(session.substring(cut))];
            assert.deepStrictEqual(events, expected, `cut at ${cut}`);
        }
    });

    it('accepts BEL and ST terminators', () => {
        assert.deepStrictEqual(new OscParser().feed(`${OSC}133;A${ST}`), [{ kind: 'prompt' }]);
        assert.deepStrictEqual(new OscParser().feed(`${OSC}133;A${BEL}`), [{ kind: 'prompt' }]);
    });

    it('reports a prompt once per prompt (redraws are ignored)', () => {
        const parser = new OscParser();
        assert.deepStrictEqual(parser.feed(`${OSC}133;A${BEL}${OSC}133;B${BEL}${OSC}133;B${BEL}${OSC}133;A${BEL}`), [{ kind: 'prompt' }]);
        assert.deepStrictEqual(parser.feed(`${OSC}133;C${BEL}${OSC}133;D;0${BEL}${OSC}133;A${BEL}`), [
            { kind: 'commandStarted', command: '' },
            { kind: 'commandFinished', exitCode: 0 },
            { kind: 'prompt' }
        ]);
    });

    it('reports B as the prompt when the shell sends no A', () => {
        assert.deepStrictEqual(new OscParser().feed(`$ ${OSC}133;B${BEL}`), [{ kind: 'prompt' }]);
    });

    it('ignores D without a running command and a missing exit code', () => {
        const parser = new OscParser();
        assert.deepStrictEqual(parser.feed(`${OSC}133;D;0${BEL}`), []);
        assert.deepStrictEqual(parser.feed(`${OSC}133;C${BEL}${OSC}133;D${BEL}`), [
            { kind: 'commandStarted', command: '' },
            { kind: 'commandFinished', exitCode: undefined }
        ]);
        assert.deepStrictEqual(parser.feed(`${OSC}133;C${BEL}${OSC}133;D;abc${BEL}`), [
            { kind: 'commandStarted', command: '' },
            { kind: 'commandFinished', exitCode: undefined }
        ]);
    });

    it('takes the command line from 633;E (with a nonce) and forgets it after C', () => {
        const parser = new OscParser();
        assert.deepStrictEqual(parser.feed(`${OSC}633;E;ls -la;nonce123${BEL}${OSC}633;C${BEL}${OSC}633;D;2${BEL}${OSC}133;C${BEL}`), [
            { kind: 'commandStarted', command: 'ls -la' },
            { kind: 'commandFinished', exitCode: 2 },
            { kind: 'commandStarted', command: '' }
        ]);
    });

    it('parses cwd from OSC 7, 633;P and 1337 and reports only changes', () => {
        const parser = new OscParser();
        assert.deepStrictEqual(parser.feed(
            `${OSC}7;file://host/a/b${BEL}${OSC}7;file://host/a/b${BEL}` +
            `${OSC}633;P;Cwd=/c\\x3bd${BEL}${OSC}1337;CurrentDir=/e${BEL}`
        ), [
            { kind: 'cwd', cwd: '/a/b' },
            { kind: 'cwd', cwd: '/c;d' },
            { kind: 'cwd', cwd: '/e' }
        ]);
    });

    it('ignores unrelated escape sequences and OSCs', () => {
        const text = `\x1b[2J\x1b[H\x1b(B${OSC}0;window title${BEL}${OSC}8;;http://x${ST}link${OSC}8;;${ST}\x1b\x1b[0m${OSC}133${BEL}${OSC}133;Z${BEL}${OSC}133;AB${BEL}`;
        assert.deepStrictEqual(feedIn(text, 3), []);
    });

    it('recovers from cancelled and aborted sequences', () => {
        assert.deepStrictEqual(new OscParser().feed(`${OSC}133;A\x18${OSC}133;C${BEL}`), [{ kind: 'commandStarted', command: '' }]);
        // ESC inside an OSC that is not ST starts a new sequence.
        assert.deepStrictEqual(new OscParser().feed(`${OSC}133;C\x1b[0m${OSC}133;A${BEL}`), [{ kind: 'prompt' }]);
    });

    it('skips oversized payloads', () => {
        const big = `${OSC}1337;File=${'x'.repeat(100_000)}${BEL}${OSC}133;A${BEL}`;
        assert.deepStrictEqual(feedIn(big, 4096), [{ kind: 'prompt' }]);
    });

    it('unescapes values', () => {
        assert.strictEqual(unescapeValue('a\\\\b\\x3bc\\x0ad'), 'a\\b;c\nd');
        assert.strictEqual(unescapeValue('plain'), 'plain');
        assert.strictEqual(unescapeValue('bad\\xZZ\\'), 'bad\\xZZ\\');
    });

    it('parses file URLs', () => {
        assert.strictEqual(parseFileUrl('file://host/Users/me'), '/Users/me');
        assert.strictEqual(parseFileUrl('file:///tmp/a%20b'), '/tmp/a b');
        assert.strictEqual(parseFileUrl('file://host/a%zz'), '/a%zz');
        assert.strictEqual(parseFileUrl('file:///C:/work'), 'C:/work');
        assert.strictEqual(parseFileUrl('kitty-shell-cwd://host/x'), '/x');
        assert.strictEqual(parseFileUrl('/raw/path'), '/raw/path');
        assert.strictEqual(parseFileUrl('garbage'), undefined);
    });
});
