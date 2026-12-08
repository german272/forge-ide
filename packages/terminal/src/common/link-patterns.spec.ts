import * as assert from 'assert';
import {
    FileLinkCandidate, MAX_LINK_SCAN_LENGTH, findFileLinks, findUrlLinks, isAbsolutePath, isPlausiblePath, normalizePath, resolveLinkPath, trimUrl
} from './link-patterns.js';

/** Link text + parsed parts, for compact assertions. */
function files(line: string): Array<{ text: string; path: string; line?: number; column?: number }> {
    return findFileLinks(line).map((link: FileLinkCandidate) => {
        const result: { text: string; path: string; line?: number; column?: number } = {
            text: line.substr(link.start, link.length),
            path: link.path
        };
        if (link.line !== undefined) {
            result.line = link.line;
        }
        if (link.column !== undefined) {
            result.column = link.column;
        }
        return result;
    });
}

function urls(line: string): Array<{ text: string; url: string }> {
    return findUrlLinks(line).map(link => ({ text: line.substr(link.start, link.length), url: link.url }));
}

describe('terminal link patterns', () => {

    describe('file links', () => {
        it('finds path:line:col and path:line', () => {
            assert.deepStrictEqual(files('src/index.ts:42:7 - error TS2322: Type'), [
                { text: 'src/index.ts:42:7', path: 'src/index.ts', line: 42, column: 7 }
            ]);
            assert.deepStrictEqual(files('/Users/me/app/main.go:10: undefined: x'), [
                { text: '/Users/me/app/main.go:10', path: '/Users/me/app/main.go', line: 10 }
            ]);
            assert.deepStrictEqual(files('./main.go:10:5: undefined: x'), [
                { text: './main.go:10:5', path: './main.go', line: 10, column: 5 }
            ]);
        });

        it('finds tsc / MSBuild style path(line,col)', () => {
            assert.deepStrictEqual(files('src/app.ts(12,5): error TS2304: Cannot find name'), [
                { text: 'src/app.ts(12,5)', path: 'src/app.ts', line: 12, column: 5 }
            ]);
            assert.deepStrictEqual(files('C:\\work\\Program.cs(3, 9): error CS1002'), [
                { text: 'C:\\work\\Program.cs(3, 9)', path: 'C:\\work\\Program.cs', line: 3, column: 9 }
            ]);
            assert.deepStrictEqual(files('lib/a.c(7): warning'), [{ text: 'lib/a.c(7)', path: 'lib/a.c', line: 7 }]);
        });

        it('finds node / jest stack frames', () => {
            assert.deepStrictEqual(files('    at Object.<anonymous> (/repo/src/a.test.js:12:15)'), [
                { text: '/repo/src/a.test.js:12:15', path: '/repo/src/a.test.js', line: 12, column: 15 }
            ]);
            assert.deepStrictEqual(files('    at run (node_modules/mocha/lib/runner.js:5:3)'), [
                { text: 'node_modules/mocha/lib/runner.js:5:3', path: 'node_modules/mocha/lib/runner.js', line: 5, column: 3 }
            ]);
            assert.deepStrictEqual(files('    at /repo/x.js:1:2'), [{ text: '/repo/x.js:1:2', path: '/repo/x.js', line: 1, column: 2 }]);
        });

        it('finds python traceback frames', () => {
            assert.deepStrictEqual(files('  File "/usr/lib/python3/x.py", line 45, in main'), [
                { text: '/usr/lib/python3/x.py", line 45', path: '/usr/lib/python3/x.py', line: 45 }
            ]);
        });

        it('finds rust, eslint and plain paths', () => {
            assert.deepStrictEqual(files('  --> src/main.rs:2:5'), [{ text: 'src/main.rs:2:5', path: 'src/main.rs', line: 2, column: 5 }]);
            assert.deepStrictEqual(files('/Users/me/app/src/a.ts'), [{ text: '/Users/me/app/src/a.ts', path: '/Users/me/app/src/a.ts' }]);
            assert.deepStrictEqual(files('\tmodified:   packages/x/README.md'), [
                { text: 'packages/x/README.md', path: 'packages/x/README.md' }
            ]);
            assert.deepStrictEqual(files('see ~/notes/todo.txt'), [{ text: '~/notes/todo.txt', path: '~/notes/todo.txt' }]);
        });

        it('finds bare file names only with an extension', () => {
            assert.deepStrictEqual(files('foo_test.go:12: expected 1'), [{ text: 'foo_test.go:12', path: 'foo_test.go', line: 12 }]);
            assert.deepStrictEqual(files('package.json  tsconfig.json'), [
                { text: 'package.json', path: 'package.json' },
                { text: 'tsconfig.json', path: 'tsconfig.json' }
            ]);
            assert.deepStrictEqual(files('Error: something failed'), []);
            assert.deepStrictEqual(files('Makefile done'), []);
        });

        it('drops sentence punctuation and quotes', () => {
            assert.deepStrictEqual(files('Wrote src/out.js.'), [{ text: 'src/out.js', path: 'src/out.js' }]);
            // Paths with spaces are not detected as one link (the parts are checked for existence).
            assert.deepStrictEqual(files('open "src/a b/c.ts"'), [{ text: 'src/a', path: 'src/a' }, { text: 'b/c.ts', path: 'b/c.ts' }]);
            assert.deepStrictEqual(files("cannot open 'lib/x.ts', skipping"), [{ text: 'lib/x.ts', path: 'lib/x.ts' }]);
            assert.deepStrictEqual(files('(src/a.ts:3)'), [{ text: 'src/a.ts:3', path: 'src/a.ts', line: 3 }]);
            assert.deepStrictEqual(files('--config=config/app.json'), [{ text: 'config/app.json', path: 'config/app.json' }]);
        });

        it('ignores URLs, times, versions, IPs and numbers', () => {
            assert.deepStrictEqual(files('see https://example.com/a/b.ts:3 and file:///x/y.ts:1'), []);
            assert.deepStrictEqual(files('ready on http://localhost:3000/app/index.html'), []);
            assert.deepStrictEqual(files('listening on localhost:3000/api/x.json'), []);
            assert.deepStrictEqual(files('webpack://app/./src/x.ts'), []);
            assert.deepStrictEqual(files('12:30:45 compiled in 1.2s'), []);
            assert.deepStrictEqual(files('v1.2.3 released 2024/01/02, 1/2 done, 10.0.0.1/24'), []);
            assert.deepStrictEqual(files('/ ./ ../ ~ //'), []);
        });

        it('ignores positions with zero and clamps them to 1', () => {
            assert.deepStrictEqual(files('src/a.ts:0:0'), [{ text: 'src/a.ts:0:0', path: 'src/a.ts', line: 1, column: 1 }]);
        });

        it('finds several links in one line with correct offsets', () => {
            const line = 'a/b.ts:1 c/d.ts(2,3) e/f.ts';
            const links = findFileLinks(line);
            assert.deepStrictEqual(links.map(l => [l.start, l.length]), [[0, 8], [9, 11], [21, 6]]);
        });

        it('scans only the head of very long lines', () => {
            const line = 'x'.repeat(MAX_LINK_SCAN_LENGTH) + ' src/late.ts:1';
            assert.deepStrictEqual(findFileLinks(line), []);
        });

        it('handles a pathological line quickly', () => {
            const line = 'a/'.repeat(2000) + ':' + '1:'.repeat(1000);
            const started = Date.now();
            findFileLinks(line);
            assert.ok(Date.now() - started < 200);
        });
    });

    describe('plausible paths', () => {
        it('accepts paths with separators that contain a letter', () => {
            assert.ok(isPlausiblePath('src/a'));
            assert.ok(isPlausiblePath('C:\\x\\y'));
            assert.ok(isPlausiblePath('./a.ts'));
            assert.ok(!isPlausiblePath('1/2'));
            assert.ok(!isPlausiblePath('C:\\1'));
            assert.ok(!isPlausiblePath('../..'));
            assert.ok(!isPlausiblePath(''));
            assert.ok(!isPlausiblePath('x/'.repeat(600)));
        });
    });

    describe('URL links', () => {
        it('finds http(s) URLs and trims punctuation', () => {
            assert.deepStrictEqual(urls('Local: http://localhost:5173/ (ready)'), [{ text: 'http://localhost:5173/', url: 'http://localhost:5173/' }]);
            assert.deepStrictEqual(urls('Docs at https://example.technology/a?b=1#c.'), [
                { text: 'https://example.technology/a?b=1#c', url: 'https://example.technology/a?b=1#c' }
            ]);
            assert.deepStrictEqual(urls('see (https://en.wikipedia.org/wiki/Foo_(bar))'), [
                { text: 'https://en.wikipedia.org/wiki/Foo_(bar)', url: 'https://en.wikipedia.org/wiki/Foo_(bar)' }
            ]);
            assert.deepStrictEqual(urls('Network: http://192.168.1.10:3000'), [{ text: 'http://192.168.1.10:3000', url: 'http://192.168.1.10:3000' }]);
            assert.deepStrictEqual(urls('"https://a.io/x"'), [{ text: 'https://a.io/x', url: 'https://a.io/x' }]);
        });

        it('adds http:// to bare localhost addresses', () => {
            assert.deepStrictEqual(urls('listening on localhost:3000/api'), [{ text: 'localhost:3000/api', url: 'http://localhost:3000/api' }]);
            assert.deepStrictEqual(urls('bound 0.0.0.0:8080, [::1]:9229'), [
                { text: '0.0.0.0:8080', url: 'http://0.0.0.0:8080' },
                { text: '[::1]:9229', url: 'http://[::1]:9229' }
            ]);
        });

        it('does not double-report localhost inside a URL', () => {
            assert.strictEqual(findUrlLinks('http://localhost:3000/x').length, 1);
            assert.strictEqual(findUrlLinks('user@localhost:22').length, 0);
        });

        it('ignores scheme-only text', () => {
            assert.deepStrictEqual(urls('http:// nothing'), []);
            assert.deepStrictEqual(urls('no links here'), []);
        });

        it('trims URLs', () => {
            assert.strictEqual(trimUrl('https://a.b/c).'), 'https://a.b/c');
            assert.strictEqual(trimUrl('https://a.b/(c)'), 'https://a.b/(c)');
            assert.strictEqual(trimUrl('https://a.b/c];'), 'https://a.b/c');
        });
    });

    describe('path resolution', () => {
        it('detects absolute paths', () => {
            assert.ok(isAbsolutePath('/x'));
            assert.ok(isAbsolutePath('C:\\x'));
            assert.ok(isAbsolutePath('d:/x'));
            assert.ok(!isAbsolutePath('x/y'));
            assert.ok(!isAbsolutePath('~/x'));
        });

        it('normalizes paths', () => {
            assert.strictEqual(normalizePath('/a/./b//c/../d'), '/a/b/d');
            assert.strictEqual(normalizePath('/../x'), '/x');
            assert.strictEqual(normalizePath('/'), '/');
            assert.strictEqual(normalizePath('C:\\a\\..\\b\\c.ts'), 'C:/b/c.ts');
            assert.strictEqual(normalizePath('a/../../b'), '../b');
            assert.strictEqual(normalizePath('a/..'), '.');
        });

        it('resolves relative paths against the cwd', () => {
            assert.strictEqual(resolveLinkPath('src/a.ts', '/repo'), '/repo/src/a.ts');
            assert.strictEqual(resolveLinkPath('./src/../lib/a.ts', '/repo/'), '/repo/lib/a.ts');
            assert.strictEqual(resolveLinkPath('../x.ts', '/repo/pkg'), '/repo/x.ts');
            assert.strictEqual(resolveLinkPath('src\\a.ts', 'C:\\repo'), 'C:/repo/src/a.ts');
            assert.strictEqual(resolveLinkPath('src/a.ts', undefined), undefined);
            assert.strictEqual(resolveLinkPath('src/a.ts', 'relative/cwd'), undefined);
        });

        it('keeps absolute paths and expands ~', () => {
            assert.strictEqual(resolveLinkPath('/etc/hosts', '/repo'), '/etc/hosts');
            assert.strictEqual(resolveLinkPath('C:/x/y.ts', '/repo'), 'C:/x/y.ts');
            assert.strictEqual(resolveLinkPath('~/a/b.txt', '/repo', '/Users/me'), '/Users/me/a/b.txt');
            assert.strictEqual(resolveLinkPath('~', '/repo', '/Users/me'), '/Users/me');
            assert.strictEqual(resolveLinkPath('~/a', '/repo'), undefined);
            assert.strictEqual(resolveLinkPath('\\\\server\\share\\x', '/repo'), undefined);
        });
    });
});
