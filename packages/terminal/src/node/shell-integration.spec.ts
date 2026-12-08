import * as assert from 'assert';
import { stripPackageManagerEnv } from './shell-integration.js';

describe('terminal shell environment', () => {

    it('drops variables yarn / npm put into the IDE environment', () => {
        const env = stripPackageManagerEnv({
            HOME: '/Users/me',
            PREFIX: '/opt/homebrew',
            INIT_CWD: '/repo',
            NODE: '/usr/local/bin/node',
            npm_lifecycle_event: 'start',
            npm_config_user_agent: 'yarn/1.22.22',
            npm_package_name: 'forge-ide',
            PATH: '/tmp/yarn--123-0.5:/repo/node_modules/.bin:/Users/me/.config/yarn/link/node_modules/.bin:/x/npm/bin/node-gyp-bin:/opt/homebrew/bin:/usr/bin'
        });
        assert.deepStrictEqual(env, { HOME: '/Users/me', PATH: '/opt/homebrew/bin:/usr/bin' });
    });

    it('keeps the environment of an IDE not started by a package manager', () => {
        const base = { HOME: '/Users/me', PREFIX: '/custom', PATH: '/repo/node_modules/.bin:/usr/bin' };
        assert.deepStrictEqual(stripPackageManagerEnv(base), base);
    });
});
