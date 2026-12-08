import * as assert from 'assert';
import {
    BufferRowText, CommandTracker, LineRef, extractBufferText, parseExitCode, parseOsc133, parseOsc633, parseOsc7, unescapeOsc633Value
} from './command-markers.js';

class FakeRef implements LineRef {
    isDisposed = false;
    constructor(public line: number) { }
    dispose(): void {
        this.isDisposed = true;
    }
}

const at = (line: number, col = 0) => ({ ref: new FakeRef(line), col });

/** Runs one complete command: prompt at `prompt`, output in [prompt + 1, end). */
function runCommand(tracker: CommandTracker<FakeRef>, prompt: number, end: number, exitCode?: number, text?: string): void {
    tracker.promptStart(new FakeRef(prompt));
    if (text !== undefined) {
        tracker.commandLine(text);
    }
    tracker.outputStart(at(prompt + 1));
    tracker.finish(at(end), exitCode);
}

describe('terminal command markers', () => {

    describe('OSC parsing', () => {
        it('parses OSC 133 A-D with exit codes', () => {
            assert.deepStrictEqual(parseOsc133('A'), { kind: 'promptStart' });
            assert.deepStrictEqual(parseOsc133('B'), { kind: 'promptEnd' });
            assert.deepStrictEqual(parseOsc133('C'), { kind: 'commandExecuted' });
            assert.deepStrictEqual(parseOsc133('D;0'), { kind: 'commandFinished', exitCode: 0 });
            assert.deepStrictEqual(parseOsc133('D;130'), { kind: 'commandFinished', exitCode: 130 });
            assert.deepStrictEqual(parseOsc133('D'), { kind: 'commandFinished', exitCode: undefined });
            assert.deepStrictEqual(parseOsc133('D;oops'), { kind: 'commandFinished', exitCode: undefined });
            assert.deepStrictEqual(parseOsc133('A;cl=m;k=i'), { kind: 'promptStart' });
        });

        it('ignores Theia\'s own OSC 133 payloads', () => {
            assert.strictEqual(parseOsc133('prompt_started'), undefined);
            assert.strictEqual(parseOsc133('command_started;6c73'), undefined);
            assert.strictEqual(parseOsc133(''), undefined);
        });

        it('parses exit codes strictly', () => {
            assert.strictEqual(parseExitCode('0'), 0);
            assert.strictEqual(parseExitCode(' 2 '), 2);
            assert.strictEqual(parseExitCode('-1'), -1);
            assert.strictEqual(parseExitCode('1.5'), undefined);
            assert.strictEqual(parseExitCode(''), undefined);
            assert.strictEqual(parseExitCode(undefined), undefined);
        });

        it('parses OSC 633 command lines with escapes and nonce', () => {
            assert.deepStrictEqual(parseOsc633('E;npm run dev'), { kind: 'commandLine', command: 'npm run dev' });
            assert.deepStrictEqual(parseOsc633('E;echo a\\x3bb;nonce123'), { kind: 'commandLine', command: 'echo a;b' });
            assert.deepStrictEqual(parseOsc633('E;dir C:\\\\Users'), { kind: 'commandLine', command: 'dir C:\\Users' });
            assert.deepStrictEqual(parseOsc633('E;line1\\x0aline2'), { kind: 'commandLine', command: 'line1\nline2' });
            assert.deepStrictEqual(parseOsc633('E'), { kind: 'commandLine', command: '' });
            assert.deepStrictEqual(parseOsc633('D;1'), { kind: 'commandFinished', exitCode: 1 });
            assert.deepStrictEqual(parseOsc633('P;Cwd=/home/u/my\\x3bdir'), { kind: 'cwd', path: '/home/u/my;dir' });
            assert.strictEqual(parseOsc633('P;IsWindows=True'), undefined);
            assert.strictEqual(parseOsc633('Z;x'), undefined);
        });

        it('unescapes OSC 633 values', () => {
            assert.strictEqual(unescapeOsc633Value('a\\\\b'), 'a\\b');
            assert.strictEqual(unescapeOsc633Value('\\x41\\x42'), 'AB');
            assert.strictEqual(unescapeOsc633Value('plain'), 'plain');
            assert.strictEqual(unescapeOsc633Value('\\\\x41'), '\\x41');
        });

        it('parses OSC 7 cwd URLs', () => {
            assert.deepStrictEqual(parseOsc7('file://host.local/Users/me/my%20project'), { kind: 'cwd', path: '/Users/me/my project' });
            assert.deepStrictEqual(parseOsc7('file:///tmp'), { kind: 'cwd', path: '/tmp' });
            assert.deepStrictEqual(parseOsc7('file://pc/C:/work/app'), { kind: 'cwd', path: 'C:/work/app' });
            assert.deepStrictEqual(parseOsc7('file://h/bad%zz'), { kind: 'cwd', path: '/bad%zz' });
            assert.strictEqual(parseOsc7('http://example.com/x'), undefined);
            assert.strictEqual(parseOsc7('garbage'), undefined);
        });
    });

    describe('CommandTracker', () => {
        it('records a command with its output range and exit code', () => {
            const tracker = new CommandTracker<FakeRef>();
            tracker.promptStart(new FakeRef(0));
            tracker.commandLine('ls');
            tracker.outputStart(at(1));
            assert.ok(tracker.runningCommand);
            const finished = tracker.finish(at(4), 0);
            assert.ok(finished);
            assert.strictEqual(finished.command, 'ls');
            assert.strictEqual(finished.exitCode, 0);
            assert.strictEqual(finished.output?.ref.line, 1);
            assert.strictEqual(finished.end?.ref.line, 4);
            assert.strictEqual(tracker.lastFinished(), finished);
            assert.strictEqual(tracker.runningCommand, undefined);
        });

        it('drops prompts where nothing was executed', () => {
            const tracker = new CommandTracker<FakeRef>();
            const first = new FakeRef(0);
            tracker.promptStart(first);
            const end = at(1);
            assert.strictEqual(tracker.finish(end, 0), undefined);
            assert.ok(first.isDisposed);
            assert.ok(end.ref.isDisposed);
            const second = new FakeRef(1);
            tracker.promptStart(second);
            const third = new FakeRef(2);
            tracker.promptStart(third);
            assert.ok(second.isDisposed);
            assert.deepStrictEqual(tracker.commands.map(c => c.prompt.line), [2]);
        });

        it('keeps output refs only for the last finished command', () => {
            const tracker = new CommandTracker<FakeRef>();
            runCommand(tracker, 0, 3, 0);
            const first = tracker.lastFinished()!;
            const firstOutput = first.output!.ref;
            const firstEnd = first.end!.ref;
            runCommand(tracker, 3, 6, 1);
            assert.ok(firstOutput.isDisposed);
            assert.ok(firstEnd.isDisposed);
            assert.ok(!first.prompt.isDisposed);
            assert.strictEqual(first.output, undefined);
            assert.strictEqual(tracker.lastFinished()?.exitCode, 1);
            assert.strictEqual(tracker.commands.length, 2);
        });

        it('anchors a command without a prompt (handlers attached late)', () => {
            const tracker = new CommandTracker<FakeRef>();
            const fallback = new FakeRef(4);
            const command = tracker.outputStart(at(5), fallback);
            assert.strictEqual(command.prompt, fallback);
            tracker.finish(at(7), 2);
            assert.strictEqual(tracker.lastFinished()?.exitCode, 2);
            const lone = new CommandTracker<FakeRef>();
            const output = at(1);
            assert.strictEqual(lone.outputStart(output).prompt, output.ref);
        });

        it('closes a command whose end was never reported when the next prompt arrives', () => {
            const tracker = new CommandTracker<FakeRef>();
            tracker.promptStart(new FakeRef(0));
            tracker.outputStart(at(1));
            tracker.promptStart(new FakeRef(5));
            const [first] = tracker.commands;
            assert.ok(first.finished);
            assert.strictEqual(first.exitCode, undefined);
            assert.strictEqual(tracker.lastFinished(), undefined, 'no end position → nothing to copy');
        });

        it('navigates to previous / next prompts from a line', () => {
            const tracker = new CommandTracker<FakeRef>();
            runCommand(tracker, 0, 10);
            runCommand(tracker, 10, 30);
            runCommand(tracker, 30, 31);
            tracker.promptStart(new FakeRef(31));
            assert.strictEqual(tracker.previous(25), 10);
            assert.strictEqual(tracker.previous(10), 0);
            assert.strictEqual(tracker.previous(0), undefined);
            assert.strictEqual(tracker.next(0), 10);
            assert.strictEqual(tracker.next(10), 30);
            assert.strictEqual(tracker.next(30), 31, 'the pending prompt counts');
            assert.strictEqual(tracker.next(31), undefined);
        });

        it('forgets commands whose prompt left the buffer', () => {
            const tracker = new CommandTracker<FakeRef>();
            runCommand(tracker, 0, 2);
            runCommand(tracker, 2, 4);
            tracker.commands[0].prompt.dispose();
            assert.deepStrictEqual(tracker.commands.map(c => c.prompt.line), [2]);
            assert.strictEqual(tracker.previous(100), 2);
        });

        it('limits the number of commands and disposes the dropped refs', () => {
            const tracker = new CommandTracker<FakeRef>({ maxCommands: 3 });
            const prompts: FakeRef[] = [];
            for (let i = 0; i < 5; i++) {
                const prompt = new FakeRef(i * 2);
                prompts.push(prompt);
                tracker.promptStart(prompt);
                tracker.outputStart(at(i * 2 + 1));
                tracker.finish(at(i * 2 + 2), 0);
            }
            assert.strictEqual(tracker.commands.length, 3);
            assert.ok(prompts[0].isDisposed && prompts[1].isDisposed);
            assert.ok(!prompts[2].isDisposed);
        });

        it('tells prompt rows from output rows', () => {
            const tracker = new CommandTracker<FakeRef>();
            tracker.promptStart(new FakeRef(0));
            tracker.outputStart(at(2));
            tracker.finish(at(5), 1);
            tracker.promptStart(new FakeRef(5));
            assert.strictEqual(tracker.isPromptLine(0), true);
            assert.strictEqual(tracker.isPromptLine(1), true, 'wrapped command line');
            assert.strictEqual(tracker.isPromptLine(2), false);
            assert.strictEqual(tracker.isPromptLine(4), false);
            assert.strictEqual(tracker.isPromptLine(5), true, 'pending prompt');
            assert.strictEqual(tracker.isPromptLine(9), true, 'below the pending prompt');
            const empty = new CommandTracker<FakeRef>();
            assert.strictEqual(empty.isPromptLine(3), false);
        });

        it('disposes all refs', () => {
            const tracker = new CommandTracker<FakeRef>();
            const prompt = new FakeRef(0);
            tracker.promptStart(prompt);
            const output = at(1);
            tracker.outputStart(output);
            tracker.dispose();
            assert.ok(prompt.isDisposed && output.ref.isDisposed);
            assert.strictEqual(tracker.commands.length, 0);
        });
    });

    describe('extractBufferText', () => {
        const rows = (texts: Array<string | [string, boolean]>) => (line: number): BufferRowText | undefined => {
            const row = texts[line];
            if (row === undefined) {
                return undefined;
            }
            return typeof row === 'string' ? { text: row, isWrapped: false } : { text: row[0], isWrapped: row[1] };
        };

        it('takes the rows between the positions, trimmed', () => {
            const read = rows(['$ ls   ', '', 'a.txt   ', 'b.txt', '   ', '$ ']);
            assert.strictEqual(extractBufferText(read, { line: 1, col: 0 }, { line: 5, col: 0 }), 'a.txt\nb.txt');
        });

        it('joins soft-wrapped rows and keeps spaces at the wrap point', () => {
            const read = rows(['out: abc ', ['def  ', true], 'next']);
            assert.strictEqual(extractBufferText(read, { line: 0, col: 0 }, { line: 3, col: 0 }), 'out: abc def\nnext');
        });

        it('respects start and end columns', () => {
            const read = rows(['$ printf hi', 'hi$ next']);
            assert.strictEqual(extractBufferText(read, { line: 1, col: 0 }, { line: 1, col: 2 }), 'hi');
            assert.strictEqual(extractBufferText(read, { line: 0, col: 2 }, { line: 0, col: 8 }), 'printf');
        });

        it('returns an empty string for empty or inverted ranges', () => {
            const read = rows(['a', 'b']);
            assert.strictEqual(extractBufferText(read, { line: 1, col: 0 }, { line: 1, col: 0 }), '');
            assert.strictEqual(extractBufferText(read, { line: 1, col: 0 }, { line: 0, col: 0 }), '');
            assert.strictEqual(extractBufferText(rows(['', '  ']), { line: 0, col: 0 }, { line: 2, col: 0 }), '');
        });

        it('skips missing rows', () => {
            const read = rows(['a']);
            assert.strictEqual(extractBufferText(read, { line: 0, col: 0 }, { line: 3, col: 0 }), 'a');
        });
    });
});
