import * as assert from 'assert';
import { collapseBreadcrumbs, computeBreadcrumbs, formatBreadcrumbs } from './breadcrumbs.js';
import { arrangeStatusBarEntry, BREADCRUMBS_STATUS_ID, NOTIFICATIONS_ENTRY } from './status-bar-order.js';
import { PROJECT_COLOR_TOKENS, projectColorToken, projectDisplayName, tabDropIndex } from './project-tabs-model.js';
import { forgeWindowChrome, titleBarControls, trafficLightInset } from './window-chrome.js';
import { bottomTabsView, domSafeId, isTerminalWidgetId, keybindingTargetsToolWindow, toolWindowIdFromArgs } from './tool-window-utils.js';

describe('breadcrumbs', () => {
    const roots = [
        { uri: 'file:///home/me/shop-api', name: 'shop-api' },
        { uri: 'file:///home/me/shop-api/packages/web', name: 'web' }
    ];

    it('segments a path from its workspace root', () => {
        assert.deepStrictEqual(computeBreadcrumbs(roots, 'file:///home/me/shop-api/src/modules/user.service.ts'),
            ['shop-api', 'src', 'modules', 'user.service.ts']);
    });

    it('picks the most specific root and decodes segments', () => {
        assert.deepStrictEqual(computeBreadcrumbs(roots, 'file:///home/me/shop-api/packages/web/My%20File.ts'), ['web', 'My File.ts']);
    });

    it('does not match a sibling folder with the same prefix', () => {
        assert.deepStrictEqual(computeBreadcrumbs(roots, 'file:///home/me/shop-api-old/a.ts'), ['home', 'me', 'shop-api-old', 'a.ts']);
    });

    it('collapses long paths and formats them for the status bar', () => {
        assert.deepStrictEqual(collapseBreadcrumbs(['p', 'a', 'b', 'c', 'd', 'e', 'f.ts'], 6), ['p', '…', 'c', 'd', 'e', 'f.ts']);
        assert.deepStrictEqual(collapseBreadcrumbs(['p', 'f.ts'], 6), ['p', 'f.ts']);
        assert.strictEqual(formatBreadcrumbs(['shop-api', 'src', 'index.ts']), 'shop-api › src › index.ts');
        assert.ok(!formatBreadcrumbs(['$(bug)']).includes('$('));
    });
});

describe('status-bar-order', () => {
    it('puts breadcrumbs first on the left and notifications last on the right', () => {
        assert.deepStrictEqual(arrangeStatusBarEntry(BREADCRUMBS_STATUS_ID, 'right', 0), { side: 'left', priority: 1_000_000 });
        const bell = arrangeStatusBarEntry(NOTIFICATIONS_ENTRY, 'right', 999_999);
        const plugin = arrangeStatusBarEntry('plugin.item', 'right', -10_000_000);
        assert.ok(bell && plugin && bell.priority < plugin.priority);
    });

    it('orders cursor, encoding, EOL, language left to right, before plugin entries', () => {
        const ids = ['editor-status-cursor-position', 'editor-status-encoding', 'editor-status-eol', 'editor-status-language'];
        const priorities = ids.map(id => arrangeStatusBarEntry(id, 'right', 0)!.priority);
        assert.deepStrictEqual([...priorities].sort((a, b) => b - a), priorities);
        const plugin = arrangeStatusBarEntry('plugin.item', 'right', 10_000_000)!;
        assert.ok(plugin.priority < priorities[priorities.length - 1]);
    });

    it('hides the bottom panel toggle and keeps other left entries after the breadcrumbs', () => {
        assert.strictEqual(arrangeStatusBarEntry('bottom-panel-toggle', 'right', -1000), undefined);
        assert.ok(arrangeStatusBarEntry('problem-marker-status', 'left', 5_000_000)!.priority < 1_000_000);
    });
});

describe('project tabs', () => {
    it('derives a stable colour token and the display name', () => {
        const token = projectColorToken('file:///home/me/shop-api');
        assert.ok(PROJECT_COLOR_TOKENS.includes(token));
        assert.strictEqual(projectColorToken('file:///home/me/shop-api'), token);
        assert.strictEqual(projectDisplayName('shop-api', true), 'shop-api');
        assert.strictEqual(projectDisplayName('shop.theia-workspace', false), 'shop');
        assert.strictEqual(projectDisplayName('.hidden', false), '.hidden');
    });

    it('computes the drop position of a dragged tab', () => {
        // [a b c d]: drag a onto the right half of c → [b c a d]
        assert.strictEqual(tabDropIndex(0, 2, false), 2);
        // drag a onto the left half of c → [b a c d]
        assert.strictEqual(tabDropIndex(0, 2, true), 1);
        // drag d onto the left half of a → [d a b c]
        assert.strictEqual(tabDropIndex(3, 0, true), 0);
        // drag c onto the right half of a → [a c b d]
        assert.strictEqual(tabDropIndex(2, 0, false), 1);
        // dropping on itself or next to itself changes nothing
        assert.strictEqual(tabDropIndex(1, 1, true), undefined);
        assert.strictEqual(tabDropIndex(1, 0, false), undefined);
        assert.strictEqual(tabDropIndex(1, 2, true), undefined);
        assert.strictEqual(tabDropIndex(-1, 2, true), undefined);
    });
});

describe('window chrome', () => {
    it('keeps the traffic lights on macOS and goes frameless elsewhere', () => {
        assert.strictEqual(titleBarControls('darwin'), 'traffic-lights');
        assert.deepStrictEqual(forgeWindowChrome('darwin').titleBarStyle, 'hidden');
        assert.deepStrictEqual(forgeWindowChrome('win32'), { frame: false });
        assert.deepStrictEqual(forgeWindowChrome('linux'), { frame: false });
        assert.ok(trafficLightInset(false) > 0);
        assert.strictEqual(trafficLightInset(true), 0);
    });
});

describe('tool-window-utils', () => {
    it('reads the tool window id from command and keybinding arguments', () => {
        assert.strictEqual(toolWindowIdFromArgs(['project']), 'project');
        assert.strictEqual(toolWindowIdFromArgs([['terminal']]), 'terminal');
        assert.strictEqual(toolWindowIdFromArgs([]), undefined);
        assert.ok(keybindingTargetsToolWindow('project', 'project'));
        assert.ok(keybindingTargetsToolWindow(['project'], 'project'));
        assert.ok(!keybindingTargetsToolWindow('commit', 'project'));
        assert.ok(!keybindingTargetsToolWindow(undefined, 'project'));
    });

    it('recognises terminals and makes DOM-safe ids', () => {
        assert.ok(isTerminalWidgetId('terminal-3'));
        assert.ok(!isTerminalWidgetId('problems'));
        assert.strictEqual(domSafeId('plugin-view-container:workbench.view.extension.x'), 'plugin-view-container-workbench-view-extension-x');
    });

    it('shows only the tabs of the current bottom tool window', () => {
        assert.deepStrictEqual(bottomTabsView(['terminal', 'problems', 'terminal'], 0), { foreign: [false, true, false], single: false });
        assert.deepStrictEqual(bottomTabsView(['terminal', 'problems'], 1), { foreign: [true, false], single: true });
        assert.deepStrictEqual(bottomTabsView(['terminal'], -1), { foreign: [true], single: true });
    });
});
