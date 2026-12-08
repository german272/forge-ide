import * as assert from 'assert';
import { isErrorLine } from './error-patterns.js';

describe('terminal error patterns', () => {

    const errors: Record<string, string[]> = {
        'tsc': [
            'src/app.ts(12,5): error TS2304: Cannot find name \'foo\'.',
            'src/app.ts:12:5 - error TS2304: Cannot find name \'foo\'.',
            'Found 2 errors in the same file, starting at: src/app.ts:12',
            'Found 1 error.'
        ],
        'eslint': [
            '  12:5   error  Missing semicolon  semi',
            '✖ 3 problems (3 errors, 0 warnings)'
        ],
        'gcc / clang / rustc': [
            'main.c:3:10: fatal error: stdio.hh: No such file or directory',
            'main.c:5:3: error: expected \';\' before \'}\' token',
            'error[E0308]: mismatched types',
            'error: could not compile `app` (bin "app") due to 1 previous error'
        ],
        'go': [
            './main.go:10:5: undefined: foo',
            '--- FAIL: TestSum (0.00s)',
            'FAIL\tgithub.com/me/app\t0.004s',
            'panic: runtime error: index out of range [3] with length 3'
        ],
        'rust runtime': ['thread \'main\' panicked at src/main.rs:4:5:'],
        'python': [
            'Traceback (most recent call last):',
            'ValueError: invalid literal for int() with base 10: \'x\'',
            'KeyError',
            'FAILED tests/test_x.py::test_a - assert 1 == 2',
            'E       assert 1 == 2',
            '=========== 1 failed, 2 passed in 0.12s ==========='
        ],
        'javascript': [
            'Error: Cannot find module \'./x\'',
            'TypeError: Cannot read properties of undefined (reading \'a\')',
            'Uncaught ReferenceError: x is not defined',
            '    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:'
        ],
        'java': [
            'Exception in thread "main" java.lang.IllegalStateException: boom',
            'FAILURE: Build failed with an exception.',
            'BUILD FAILED in 3s'
        ],
        'jest / vitest / mocha': [
            'FAIL src/sum.test.ts',
            ' FAIL  src/sum.test.ts > sum > adds',
            '  ● sum › adds numbers',
            '  ✕ adds numbers (3 ms)',
            '   × adds numbers 2ms',
            '  2 failing',
            'Tests:       1 failed, 4 passed, 5 total'
        ],
        'package managers': [
            'npm ERR! code ELIFECYCLE',
            'npm error Missing script: "dev"',
            'error Command failed with exit code 1.',
            ' ERR_PNPM_NO_SCRIPT  Missing script: dev'
        ],
        'build tools and logs': [
            'ERROR in ./src/index.ts 3:7',
            '[ERROR] Failed to execute goal',
            '2024-05-01 12:00:00 ERROR Something broke',
            'make: *** [Makefile:3: all] Error 1',
            'make[1]: *** [build] Error 2',
            'Failed to compile.',
            '[vite] Internal server error: Transform failed'
        ],
        'shells': [
            'zsh: command not found: foo',
            'bash: foo: command not found'
        ]
    };

    for (const [family, lines] of Object.entries(errors)) {
        it(`detects ${family} errors`, () => {
            for (const line of lines) {
                assert.ok(isErrorLine(line), `expected an error: ${line}`);
            }
        });
    }

    it('leaves ordinary output alone', () => {
        const ordinary = [
            '',
            '$ ls',
            'Found 0 errors. Watching for file changes.',
            'src/errors/handler.ts',
            'error.ts  index.ts',
            'PASS src/sum.test.ts',
            '  ✓ adds numbers (2 ms)',
            'Tests:       0 failed, 5 passed, 5 total',
            '  5 passing (12ms)',
            'warning: unused variable: `x`',
            'npm WARN deprecated foo@1.0.0',
            'console.error is used for logs',
            'onError: retrying',
            '{"error": null, "ok": true}',
            'ready in 312 ms',
            'Compiled successfully.',
            'total 0',
            'Errors are handled by the middleware'
        ];
        for (const line of ordinary) {
            assert.ok(!isErrorLine(line), `expected no error: ${line}`);
        }
    });

    it('tests only the head of very long lines', () => {
        assert.ok(!isErrorLine('x'.repeat(10_000) + ' error TS1005: x'));
        assert.ok(isErrorLine('error TS1005: x ' + 'x'.repeat(10_000)));
    });

    it('is fast on long junk lines', () => {
        const junk = ('ABCDEFGHIJ'.repeat(50) + ' ').repeat(20);
        const started = Date.now();
        for (let i = 0; i < 1000; i++) {
            isErrorLine(junk);
        }
        assert.ok(Date.now() - started < 500);
    });
});
