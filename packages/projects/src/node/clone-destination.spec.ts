import * as assert from 'assert';
import { repositoryNameFromUrl, suggestCloneDestination, uniqueDestination } from './clone-destination.js';

describe('clone-destination', () => {

    describe('repositoryNameFromUrl', () => {
        it('reads https, ssh and scp-like URLs', () => {
            assert.strictEqual(repositoryNameFromUrl('https://github.com/org/repo.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('https://github.com/org/repo'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('https://github.com/org/repo.git/'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('https://github.com/org/repo///'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('https://host/org/repo.git?ref=main#readme'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('ssh://git@host:2222/org/repo.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('git@github.com:org/repo.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('git@github.com:repo.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('  git@github.com:org/My.Repo.GIT  '), 'My.Repo');
        });

        it('reads local paths', () => {
            assert.strictEqual(repositoryNameFromUrl('file:///tmp/repo.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('/Users/me/src/repo/.git'), 'repo');
            assert.strictEqual(repositoryNameFromUrl('../repo'), 'repo');
        });

        it('gives up on empty input', () => {
            assert.strictEqual(repositoryNameFromUrl(''), undefined);
            assert.strictEqual(repositoryNameFromUrl('/'), undefined);
            assert.strictEqual(repositoryNameFromUrl('.git'), undefined);
        });
    });

    describe('uniqueDestination', () => {
        it('adds -2, -3 while the path exists', () => {
            const existing = new Set(['/dev/repo', '/dev/repo-2']);
            assert.strictEqual(uniqueDestination('/dev/repo', p => existing.has(p)), '/dev/repo-3');
            assert.strictEqual(uniqueDestination('/dev/other', p => existing.has(p)), '/dev/other');
        });
    });

    describe('suggestCloneDestination', () => {
        it('joins the parent folder and the repository name', () => {
            assert.strictEqual(suggestCloneDestination('git@host:org/app.git', '/Users/me/dev/', () => false), '/Users/me/dev/app');
            assert.strictEqual(suggestCloneDestination('', '/Users/me/dev', () => false), '/Users/me/dev/repository');
        });
    });
});
