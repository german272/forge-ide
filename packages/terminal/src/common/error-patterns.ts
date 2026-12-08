/**
 * Pure detection of error lines in terminal output (compilers, linters, test runners, package
 * managers, runtimes). Used to put a subtle highlight on new output lines; it must be cheap, so all
 * patterns are compiled into one regular expression and only the head of a line is tested.
 */

/** Only this many characters of a line are tested. */
export const MAX_ERROR_SCAN_LENGTH = 512;

/** Each source is one family of error lines; see error-patterns.spec.ts for examples. */
const ERROR_SOURCES: readonly string[] = [
    // TypeScript: `src/a.ts(1,2): error TS2322:` and pretty `src/a.ts:1:2 - error TS2322:`
    '\\berror TS\\d+\\b',
    // gcc / clang / rustc / go vet / generic tools: `x.c:1:2: error: …`, `error: …`, `error[E0308]: …`, `fatal error:`
    '(?:^|[\\s:\\]])(?:fatal )?error(?:\\[[A-Za-z]*\\d*\\])?:',
    // yarn / pnpm / cargo: `error Command failed …` at the line start
    '^\\s*error\\s',
    // Log levels and build tools: `ERROR in ./src`, `[ERROR]`, `ERROR:` (whole word, uppercase)
    '\\bERROR\\b',
    // JS / Python / Java exceptions: `Error: …`, `TypeError: …`, `ValueError: …`, `java.lang.IllegalStateException: …`
    // (package segments end with a dot and the class name starts uppercase: no nested ambiguity, linear time)
    '(?:^|\\s)(?:[a-z][\\w$]*\\.)*(?:[A-Z][\\w$]*)?(?:Error|Exception)(?::|$|\\s\\[)',
    '^Uncaught\\s',
    // Python traceback header
    '^Traceback \\(most recent call last\\):',
    // npm: `npm ERR! …` (npm ≤ 8) and `npm error …` (npm ≥ 9)
    '^npm (?:ERR!|error)\\s',
    // pnpm: ` ERR_PNPM_NO_SCRIPT  Missing script`
    '^\\s*ERR_[A-Z0-9_]+\\b',
    // eslint stylish: `  12:5  error  Missing semicolon  semi`, summary `✖ 3 problems (3 errors, 0 warnings)`
    '^\\s+\\d+:\\d+\\s+error\\s',
    '^\\s*✖ \\d+ problems?\\b',
    // Test runners: jest / vitest `FAIL src/x.test.ts`, go `--- FAIL: TestX`, `FAIL\tpkg`
    '^\\s*(?:--- )?FAIL(?:ED)?\\b',
    // pytest assertion detail lines `E       assert 1 == 2`
    '^E {3,}\\S',
    // jest failure headers `  ● Suite › test`
    '^\\s+● \\S',
    // Summaries: mocha `  3 failing`, jest/vitest `Tests: 2 failed`, pytest `1 failed, 2 passed`, tsc `Found 2 errors`
    '\\b[1-9]\\d* fail(?:ing|ed)\\b',
    '^Found [1-9]\\d* errors?\\b',
    // Failure marks of test runners: ✕ ✗ ✖ × ❌ at the line start
    '^\\s*[✕✗✖×❌]\\s',
    // Go build diagnostics: `./main.go:10:5: undefined: x`
    '^\\S+\\.go:\\d+(?::\\d+)?:\\s',
    // Go / Rust runtime failures
    '^panic:\\s',
    '^thread \'.*\' panicked at\\b',
    // make / gradle / maven
    '^make(?:\\[\\d+\\])?: \\*\\*\\*',
    '^FAILURE:',
    '\\bBUILD FAILED\\b',
    // Shells
    ': command not found$',
    '^zsh: (?:command not found|no such file or directory)',
    // Generic "Failed to compile."
    '^\\s*Failed to compile\\b'
];

const ERROR_LINE = new RegExp(ERROR_SOURCES.join('|'));

/** Whether a line of terminal output looks like an error (compiler, test runner, runtime). */
export function isErrorLine(text: string): boolean {
    const head = text.length > MAX_ERROR_SCAN_LENGTH ? text.slice(0, MAX_ERROR_SCAN_LENGTH) : text;
    if (head.length < 4) {
        return false;
    }
    return ERROR_LINE.test(head);
}
