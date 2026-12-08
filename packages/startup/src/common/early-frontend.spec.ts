import * as assert from 'node:assert';
import { backendArgsWithPort, isBackendRequest, isEarlyFrontendEnabled } from './early-frontend.js';

describe('early-frontend', () => {

    it('is on by default and off with FORGE_EARLY_FRONTEND=0, --no-cluster or an explicit --port', () => {
        assert.strictEqual(isEarlyFrontendEnabled(['main.js', '/ws'], {}), true);
        assert.strictEqual(isEarlyFrontendEnabled([], { FORGE_EARLY_FRONTEND: '0' }), false);
        assert.strictEqual(isEarlyFrontendEnabled(['--no-cluster'], {}), false);
        assert.strictEqual(isEarlyFrontendEnabled(['--port=3000'], {}), false);
        assert.strictEqual(isEarlyFrontendEnabled(['--port', '3000'], {}), false);
    });

    it('passes the reserved port to the backend', () => {
        assert.deepStrictEqual(backendArgsWithPort(['/ws'], 5123), ['/ws', '--port=5123']);
    });

    it('recognises requests to the backend port only', () => {
        assert.strictEqual(isBackendRequest('ws://localhost:5123/socket.io/?EIO=4', 5123), true);
        assert.strictEqual(isBackendRequest('http://127.0.0.1:5123/file', 5123), true);
        assert.strictEqual(isBackendRequest('http://localhost:5124/', 5123), false);
        assert.strictEqual(isBackendRequest('https://example.com:5123/', 5123), false);
        assert.strictEqual(isBackendRequest('not a url', 5123), false);
    });
});
