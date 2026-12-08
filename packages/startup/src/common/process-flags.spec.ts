import * as assert from 'node:assert';
import { backendExecArgv, flagsFromEnv, mergeFlags, rendererJsFlags } from './process-flags.js';
import { mergeFeatureList } from './chromium-switches.js';

describe('process-flags', () => {

    it('adds the semi-space limit to the renderer js-flags set by other modules', () => {
        assert.strictEqual(rendererJsFlags('--expose-gc', {}), '--expose-gc --max-semi-space-size=2');
        assert.strictEqual(rendererJsFlags('', {}), '--max-semi-space-size=2');
    });

    it('replaces a flag of the same name instead of repeating it', () => {
        assert.deepStrictEqual(mergeFlags(['--max-semi-space-size=16', '--expose-gc'], ['--max-semi-space-size=2']),
            ['--expose-gc', '--max-semi-space-size=2']);
        assert.deepStrictEqual(mergeFlags(['--lazy'], ['--no-lazy']), ['--no-lazy']);
        assert.deepStrictEqual(mergeFlags(['--max_semi_space_size=8'], ['--max-semi-space-size=2']), ['--max-semi-space-size=2']);
    });

    it('keeps the execArgv of Electron main for the backend (e.g. --inspect of a debug session)', () => {
        assert.deepStrictEqual(backendExecArgv(['--inspect=0'], {}), ['--inspect=0', '--max-semi-space-size=2']);
    });

    it('takes flags from the environment for measurements', () => {
        assert.deepStrictEqual(flagsFromEnv('none', ['--a']), []);
        assert.deepStrictEqual(flagsFromEnv('', ['--a']), []);
        assert.deepStrictEqual(flagsFromEnv(' --b  --c=1 ', ['--a']), ['--b', '--c=1']);
        assert.deepStrictEqual(flagsFromEnv(undefined, ['--a']), ['--a']);
        assert.strictEqual(rendererJsFlags('--expose-gc', { FORGE_RENDERER_JS_FLAGS: 'none' }), '--expose-gc');
        assert.deepStrictEqual(backendExecArgv([], { FORGE_BACKEND_FLAGS: '--max-semi-space-size=1' }), ['--max-semi-space-size=1']);
    });

    it('adds a Chromium feature once', () => {
        assert.strictEqual(mergeFeatureList('', 'X'), 'X');
        assert.strictEqual(mergeFeatureList('A, B', 'X'), 'A,B,X');
        assert.strictEqual(mergeFeatureList('X,A', 'X'), 'X,A');
    });
});
