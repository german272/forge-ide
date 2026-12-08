import * as assert from 'assert';
import type { GitConsoleEntry } from '../../common/git-protocol.js';
import {
    ConsoleModel, ConsoleRow, entryStatusText, formatDuration, MAX_LINE_CHARS, MAX_LINES_PER_ENTRY, resolveCarriageReturns
} from './console-model.js';

function entry(id: number, extra: Partial<GitConsoleEntry> = {}): GitConsoleEntry {
    return { id, repo: '/work/app', commandLine: `git cmd ${id}`, startedAt: 0, background: false, ...extra };
}

function text(rows: readonly ConsoleRow[]): string[] {
    return rows.map(row => {
        switch (row.kind) {
            case 'header': return `$ ${row.state.entry.commandLine}`;
            case 'output': return `${row.stream === 'stderr' ? '!' : ' '} ${row.text}`;
            default: return `… ${row.count}`;
        }
    });
}

describe('console-model', () => {

    it('splits output into lines as chunks arrive and flushes the last line on exit', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(1));
        model.applyUpdate({ entryId: 1, append: { stream: 'stdout', text: 'one\ntw' } });
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 1', '  one', '  tw']);
        model.applyUpdate({ entryId: 1, append: { stream: 'stdout', text: 'o\r\nthree' } });
        model.applyUpdate({ entryId: 1, append: { stream: 'stderr', text: 'warning' } });
        model.applyUpdate({ entryId: 1, exitCode: 1, durationMs: 1500 });
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 1', '  one', '  two', '  three', '! warning']);
        assert.strictEqual(entryStatusText(model.get(1)!), 'exit 1 · 1.5 s');
    });

    it('overwrites progress lines at carriage returns', () => {
        assert.strictEqual(resolveCarriageReturns('Receiving 10%\rReceiving 55%\rReceiving 100%, done.'), 'Receiving 100%, done.');
        assert.strictEqual(resolveCarriageReturns('done\r'), 'done');
        const model = new ConsoleModel();
        model.addEntry(entry(1));
        model.applyUpdate({ entryId: 1, append: { stream: 'stderr', text: 'Counting 1%\r' } });
        model.applyUpdate({ entryId: 1, append: { stream: 'stderr', text: 'Counting 50%\r' } });
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 1', '! Counting 50%'], 'the live line shows the latest progress');
        model.applyUpdate({ entryId: 1, append: { stream: 'stderr', text: 'Counting 100%, done.\n' } });
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 1', '! Counting 100%, done.']);
    });

    it('shows background commands as a header only, and can leave them out', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(1, { background: true, commandLine: 'git status' }));
        model.applyUpdate({ entryId: 1, append: { stream: 'stdout', text: 'ignored\n' } });
        model.addEntry(entry(2));
        assert.deepStrictEqual(text(model.rows()), ['$ git status', '$ git cmd 2']);
        assert.deepStrictEqual(text(model.rows(false)), ['$ git cmd 2']);
    });

    it('merges the snapshot with live entries by id, in id order', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(3));
        model.load([
            { entry: entry(1), output: 'a\nb', exitCode: 0, durationMs: 5 },
            { entry: entry(3), output: 'duplicate' }
        ]);
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 1', '  a', '  b', '$ git cmd 3']);
        assert.strictEqual(entryStatusText(model.get(1)!), '5 ms');
        assert.strictEqual(entryStatusText(model.get(3)!), 'running…');
    });

    it('clear drops everything and ignores late events of cleared entries', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(1));
        model.addEntry(entry(2));
        model.clear();
        assert.strictEqual(model.rows().length, 0);
        assert.strictEqual(model.applyUpdate({ entryId: 2, exitCode: 0 }), false);
        model.load([{ entry: entry(1), output: '' }]);
        assert.strictEqual(model.size, 0, 'an old snapshot does not bring them back');
        model.addEntry(entry(3));
        assert.deepStrictEqual(text(model.rows()), ['$ git cmd 3']);
    });

    it('keeps at most maxEntries commands (oldest dropped)', () => {
        const model = new ConsoleModel(2);
        model.addEntry(entry(1));
        model.addEntry(entry(2));
        model.addEntry(entry(3));
        assert.strictEqual(model.size, 2);
        assert.strictEqual(model.get(1), undefined);
    });

    it('truncates long lines and very long outputs', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(1));
        model.applyUpdate({ entryId: 1, append: { stream: 'stdout', text: `${'x'.repeat(MAX_LINE_CHARS + 10)}\n` } });
        const line = model.rows()[1];
        assert.ok(line.kind === 'output' && line.text.length === MAX_LINE_CHARS + 1 && line.text.endsWith('…'));
        model.applyUpdate({ entryId: 1, append: { stream: 'stdout', text: 'l\n'.repeat(MAX_LINES_PER_ENTRY + 5) } });
        const rows = model.rows();
        assert.strictEqual(rows.length, 1 + MAX_LINES_PER_ENTRY + 1);
        const last = rows[rows.length - 1];
        assert.ok(last.kind === 'more' && last.count === 6);
    });

    it('caches rows until the next change', () => {
        const model = new ConsoleModel();
        model.addEntry(entry(1));
        const rows = model.rows();
        assert.strictEqual(model.rows(), rows);
        const version = model.version;
        model.applyUpdate({ entryId: 1, exitCode: 0 });
        assert.notStrictEqual(model.rows(), rows);
        assert.ok(model.version > version);
    });

    it('formatDuration', () => {
        assert.strictEqual(formatDuration(42.4), '42 ms');
        assert.strictEqual(formatDuration(2400), '2.4 s');
        assert.strictEqual(formatDuration(65_000), '1 min 5 s');
    });
});
