import * as assert from 'assert';
import { defaultScriptId, scriptFile } from './run-scripts.js';

describe('default run configuration', () => {

    it('prefers dev, then start, else the first script', () => {
        const script = (name: string) => ({ id: `npm:package.json:${name}`, name });
        assert.strictEqual(defaultScriptId([script('build'), script('start'), script('dev')]), 'npm:package.json:dev');
        assert.strictEqual(defaultScriptId([script('build'), script('start')]), 'npm:package.json:start');
        assert.strictEqual(defaultScriptId([script('lint'), script('test')]), 'npm:package.json:lint');
        assert.strictEqual(defaultScriptId([]), undefined);
    });
});

describe('script source file', () => {

    it('takes the file from the script id', () => {
        assert.strictEqual(scriptFile({ id: 'npm:package.json:dev', source: 'npm', name: 'dev' }), 'package.json');
        assert.strictEqual(scriptFile({ id: 'npm:apps/web/package.json:build:prod', source: 'npm', name: 'build:prod' }), 'apps/web/package.json');
        assert.strictEqual(scriptFile({ id: 'vscode-task:.vscode/tasks.json:lint', source: 'vscode-task', name: 'lint' }), '.vscode/tasks.json');
        assert.strictEqual(scriptFile({ id: 'odd', source: 'make', name: 'all' }), 'make');
    });
});
