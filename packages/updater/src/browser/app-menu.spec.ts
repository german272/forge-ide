import * as assert from 'assert';
import { ForgeUpdateCommands } from '@forge/core';
import { withCheckForUpdates } from './app-menu.js';

describe('macOS app menu', () => {

    const theiaAppMenu = { label: 'Theia', submenu: [{ role: 'about' as const }, { type: 'separator' as const }, { role: 'quit' as const }] };

    it('puts Check for Updates… right after About, once', () => {
        const execute = (): void => undefined;
        const menu = withCheckForUpdates(theiaAppMenu, execute);
        assert.deepStrictEqual(menu.submenu?.map(item => item.role ?? item.id ?? item.type), ['about', ForgeUpdateCommands.CHECK, 'separator', 'quit']);
        assert.strictEqual(menu.submenu?.[1].label, 'Check for Updates…');
        assert.strictEqual(menu.submenu?.[1].execute, execute);
        assert.strictEqual(withCheckForUpdates(menu, execute), menu);
        assert.strictEqual(theiaAppMenu.submenu.length, 3, 'input untouched');
    });
});
