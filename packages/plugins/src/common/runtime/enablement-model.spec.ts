import * as assert from 'assert';
import { quoteNodeOption, withoutRequire, withRequire } from './node-options.js';
import { parseProcessFootprintMb } from './footprint.js';
import {
    isSafeProjectId, normalizePluginId, parseProjectPluginsFile, serializeProjectPluginsFile, withPluginDisabled
} from './enablement-model.js';
import { LineDecoder } from './hook-protocol.js';

describe('enablement-model', () => {
    it('normalizes ids: lower-case, no version', () => {
        assert.strictEqual(normalizePluginId(' Vscode.Markdown '), 'vscode.markdown');
        assert.strictEqual(normalizePluginId('ms-python.python@2024.1.0'), 'ms-python.python');
        assert.strictEqual(normalizePluginId('<unpublished>.x'), '<unpublished>.x');
    });

    it('refuses project ids that could leave the projects folder', () => {
        assert.ok(isSafeProjectId('3f2b8c1e-1234-4abc-9def-001122334455'));
        assert.ok(!isSafeProjectId('../etc'));
        assert.ok(!isSafeProjectId('a/b'));
        assert.ok(!isSafeProjectId(''));
        assert.ok(!isSafeProjectId('a..b'));
    });

    it('parses the file, tolerating junk and keeping unknown keys', () => {
        assert.deepStrictEqual(parseProjectPluginsFile(undefined), { disabled: [] });
        assert.deepStrictEqual(parseProjectPluginsFile('not json'), { disabled: [] });
        assert.deepStrictEqual(parseProjectPluginsFile('[1]'), { disabled: [] });
        assert.deepStrictEqual(parseProjectPluginsFile('{"disabled":["B.b","a.a",3,"a.a",""],"note":1}'), { disabled: ['a.a', 'b.b'], note: 1 });
    });

    it('disables and enables idempotently, sorted', () => {
        let file = parseProjectPluginsFile('{"disabled":["z.z"]}');
        file = withPluginDisabled(file, 'Vscode.Markdown', true);
        file = withPluginDisabled(file, 'vscode.markdown', true);
        assert.deepStrictEqual(file.disabled, ['vscode.markdown', 'z.z']);
        file = withPluginDisabled(file, 'z.z', false);
        file = withPluginDisabled(file, 'never.there', false);
        assert.deepStrictEqual(file.disabled, ['vscode.markdown']);
        assert.strictEqual(serializeProjectPluginsFile(file), '{\n  "disabled": [\n    "vscode.markdown"\n  ]\n}\n');
    });
});

describe('node-options', () => {
    const hook = '/Applications/Forge IDE.app/Contents/Resources/app/lib/backend/forge-plugin-profiler-hook.cjs';

    it('quotes paths with spaces and quotes', () => {
        assert.strictEqual(quoteNodeOption('/a b/"c"\\d'), '"/a b/\\"c\\"\\\\d"');
    });

    it('appends the hook once and removes exactly it', () => {
        const added = withRequire('--max-old-space-size=4096', hook);
        assert.strictEqual(added, `--max-old-space-size=4096 --require "${hook}"`);
        assert.strictEqual(withRequire(added, hook), added);
        assert.strictEqual(withoutRequire(added, hook), '--max-old-space-size=4096');
        assert.strictEqual(withRequire(undefined, hook), `--require "${hook}"`);
        assert.strictEqual(withoutRequire(withRequire('', hook), hook), undefined);
        assert.strictEqual(withoutRequire(undefined, hook), undefined);
        assert.strictEqual(withoutRequire('--title "a  b"', hook), '--title "a  b"');
    });
});

describe('footprint', () => {
    it('reads the process header or the summary', () => {
        const single = '======\nElectron [123]: 64-bit    Footprint: 182 MB (16384 bytes per page)\n======\n';
        assert.strictEqual(parseProcessFootprintMb(single), 182);
        assert.strictEqual(parseProcessFootprintMb('zsh [1]: 64-bit    Footprint: 2400 KB (16384 bytes per page)'), 2.3);
        assert.strictEqual(parseProcessFootprintMb('...\nSummary Footprint: 1.5 GB\n'), 1536);
        assert.strictEqual(parseProcessFootprintMb('footprint: no such process'), undefined);
    });
});

describe('hook-protocol', () => {
    it('decodes newline-delimited JSON across chunks and skips junk', () => {
        const decoder = new LineDecoder<{ n: number }>();
        assert.deepStrictEqual(decoder.push('{"n":1}\n{"n"'), [{ n: 1 }]);
        assert.deepStrictEqual(decoder.push(':2}\nnot json\n\n{"n":3}\n'), [{ n: 2 }, { n: 3 }]);
    });
});
