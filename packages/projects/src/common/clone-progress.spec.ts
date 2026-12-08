import * as assert from 'assert';
import { CloneOutputBuffer, overallClonePercent, parseProgressLine } from './clone-progress.js';

describe('clone-progress', () => {

    describe('parseProgressLine', () => {
        it('reads the phase and the percentage', () => {
            assert.deepStrictEqual(parseProgressLine('Receiving objects:  42% (420/1000), 1.20 MiB | 2.00 MiB/s'),
                { phase: 'Receiving objects', percent: 42 });
            assert.deepStrictEqual(parseProgressLine('remote: Counting objects: 100% (12/12), done.'),
                { phase: 'Counting objects', percent: 100 });
            assert.deepStrictEqual(parseProgressLine('Resolving deltas:   7% (1/14)'), { phase: 'Resolving deltas', percent: 7 });
        });

        it('ignores other lines', () => {
            assert.strictEqual(parseProgressLine("Cloning into 'repo'..."), undefined);
            assert.strictEqual(parseProgressLine("fatal: repository 'x' does not exist"), undefined);
            assert.strictEqual(parseProgressLine('remote: Total 12 (delta 0), reused 0 (delta 0)'), undefined);
            assert.strictEqual(parseProgressLine(''), undefined);
        });
    });

    describe('overallClonePercent', () => {
        it('maps phases onto the whole clone', () => {
            assert.strictEqual(overallClonePercent({ phase: 'Counting objects', percent: 100 }), 5);
            assert.strictEqual(overallClonePercent({ phase: 'Receiving objects', percent: 0 }), 5);
            assert.strictEqual(overallClonePercent({ phase: 'Receiving objects', percent: 100 }), 80);
            assert.strictEqual(overallClonePercent({ phase: 'Resolving deltas', percent: 50 }), 88);
            assert.strictEqual(overallClonePercent({ phase: 'Updating files', percent: 100 }), 100);
            assert.strictEqual(overallClonePercent({ phase: 'Filtering content', percent: 10 }), undefined);
        });
    });

    describe('CloneOutputBuffer', () => {
        it('splits on carriage returns and newlines across chunks', () => {
            const buffer = new CloneOutputBuffer();
            assert.deepStrictEqual(buffer.push("Cloning into 'repo'...\nReceiving objects:  1"), ["Cloning into 'repo'..."]);
            assert.deepStrictEqual(buffer.push('0% (1/10)\rReceiving objects:  20% (2/10)\r'),
                ['Receiving objects:  10% (1/10)', 'Receiving objects:  20% (2/10)']);
            assert.deepStrictEqual(buffer.push('fatal: early EOF'), []);
            assert.deepStrictEqual(buffer.end(), ['fatal: early EOF']);
        });

        it('keeps the last non-progress lines for errors', () => {
            const buffer = new CloneOutputBuffer(2);
            buffer.push("Cloning into 'repo'...\n");
            buffer.push('Receiving objects:  50% (5/10)\r');
            buffer.push("remote: Repository not found.\nfatal: repository 'https://x/y' not found\n");
            assert.strictEqual(buffer.tail(), "remote: Repository not found.\nfatal: repository 'https://x/y' not found");
        });
    });
});
