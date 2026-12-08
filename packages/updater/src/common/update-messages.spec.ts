import * as assert from 'assert';
import { availableMessage, downloadPercent, formatBytes, readyMessage, updateStatusText, upToDateMessage } from './update-messages.js';

describe('update messages', () => {

    it('formats sizes and percentages', () => {
        assert.strictEqual(formatBytes(512), '512 B');
        assert.strictEqual(formatBytes(2048), '2 KB');
        assert.strictEqual(formatBytes(150 * 1024 * 1024), '150.0 MB');
        assert.strictEqual(downloadPercent(50, 200), 25);
        assert.strictEqual(downloadPercent(300, 200), 100);
        assert.strictEqual(downloadPercent(50, undefined), undefined);
        assert.strictEqual(downloadPercent(50, 0), undefined);
    });

    it('shows a status item only while downloading and when ready', () => {
        assert.strictEqual(updateStatusText({ kind: 'idle' }), undefined);
        assert.strictEqual(updateStatusText({ kind: 'available', version: '2.0.0' }), undefined);
        assert.strictEqual(updateStatusText({ kind: 'downloading', version: '2.0.0', receivedBytes: 10, totalBytes: 40 })?.text, '$(sync~spin) Updating 25%');
        assert.strictEqual(updateStatusText({ kind: 'downloading', version: '2.0.0', receivedBytes: 2048 })?.text, '$(sync~spin) Updating 2 KB');
        assert.strictEqual(updateStatusText({ kind: 'ready', version: '2.0.0' })?.text, '$(arrow-circle-up) Restart to Update');
        assert.strictEqual(updateStatusText({ kind: 'ready', version: '2.0.0', installBlockedReason: 'dev build' })?.tooltip, 'dev build');
    });

    it('words the notifications', () => {
        assert.strictEqual(availableMessage('2.0.0', '1.0.0', 1024 * 1024), 'Forge IDE 2.0.0 is available (1.0 MB). You have 1.0.0.');
        assert.strictEqual(availableMessage('2.0.0', undefined, undefined), 'Forge IDE 2.0.0 is available.');
        assert.match(readyMessage('2.0.0', undefined), /ready to install/);
        assert.match(readyMessage('2.0.0', 'Not packaged.'), /downloaded and verified\. Not packaged\./);
        assert.strictEqual(upToDateMessage('1.0.0'), 'Forge IDE is up to date (1.0.0).');
    });
});
