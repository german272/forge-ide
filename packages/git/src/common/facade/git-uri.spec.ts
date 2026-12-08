import * as assert from 'assert';
import { deepestRoot, isEqualOrInside, joinRepoPath, resolveGitPath, toRepoRelative } from './facade-paths.js';
import { gitUriQuery, parseGitUriQuery, revisionSpec } from './git-uri.js';

describe('facade git URIs and paths', () => {

    it('round-trips the query of git: URIs and rejects foreign ones', () => {
        assert.deepStrictEqual(parseGitUriQuery(gitUriQuery('/r/a.ts', 'HEAD')), { path: '/r/a.ts', ref: 'HEAD' });
        assert.deepStrictEqual(parseGitUriQuery('{"path":"/r/a.ts","ref":"~","submoduleOf":"/r"}'), { path: '/r/a.ts', ref: '~', submoduleOf: '/r' });
        assert.deepStrictEqual(parseGitUriQuery('{"path":"/r/a.ts"}'), { path: '/r/a.ts', ref: '' });
        assert.strictEqual(parseGitUriQuery(''), undefined);
        assert.strictEqual(parseGitUriQuery('not json'), undefined);
        assert.strictEqual(parseGitUriQuery('{"ref":"HEAD"}'), undefined);
        assert.strictEqual(parseGitUriQuery('null'), undefined);
    });

    it('turns VS Code refs into object names', () => {
        assert.strictEqual(revisionSpec('HEAD', 'src/a.ts'), 'HEAD:src/a.ts');
        assert.strictEqual(revisionSpec('abc123', 'a.ts'), 'abc123:a.ts');
        assert.strictEqual(revisionSpec('~', 'a.ts'), ':a.ts');
        assert.strictEqual(revisionSpec('', 'a.ts'), ':a.ts');
        assert.strictEqual(revisionSpec('~3', 'a.ts'), ':3:a.ts');
    });

    it('relativizes paths to a repository', () => {
        assert.strictEqual(toRepoRelative('/r', '/r/src/a.ts'), 'src/a.ts');
        assert.strictEqual(toRepoRelative('/r/', '/r'), '.');
        assert.strictEqual(toRepoRelative('/r', '/rx/a.ts'), undefined);
        assert.strictEqual(toRepoRelative('/r', 'src/a.ts'), 'src/a.ts');
        assert.strictEqual(toRepoRelative('/r', './a.ts'), 'a.ts');
        assert.strictEqual(joinRepoPath('/r', 'a/b'), '/r/a/b');
        assert.strictEqual(joinRepoPath('/r', '.'), '/r');
        assert.ok(isEqualOrInside('/r/a', '/r'));
        assert.ok(!isEqualOrInside('/rr/a', '/r'));
        assert.strictEqual(deepestRoot(['/r', '/r/sub', '/x'], '/r/sub/f.ts'), '/r/sub');
        assert.strictEqual(deepestRoot(['/r'], '/elsewhere/f.ts'), undefined);
    });

    it('resolves the git binary from the setting, then PATH', () => {
        const executables = new Set(['/opt/git/bin/git', '/usr/bin/git']);
        const isExecutable = (path: string) => executables.has(path);
        assert.strictEqual(resolveGitPath('/opt/git/bin/git', '/usr/bin', isExecutable), '/opt/git/bin/git');
        assert.strictEqual(resolveGitPath(['/missing', '/opt/git/bin/git'], '', isExecutable), '/opt/git/bin/git');
        assert.strictEqual(resolveGitPath(null, '/bin:/usr/bin', isExecutable), '/usr/bin/git');
        assert.strictEqual(resolveGitPath(undefined, '/nowhere', isExecutable), 'git');
    });
});
