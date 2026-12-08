import * as assert from 'assert';
import { checkDependencies, declaredDependencies, describeMissing, needsInstall, packagePath } from './dependency-check.js';

const pkg = (value: object) => JSON.stringify(value);

describe('dependency-check', () => {

    it('collects dependencies and devDependencies once, skipping optional and peer ones', () => {
        assert.deepStrictEqual(declaredDependencies(pkg({
            dependencies: { react: '^19', '@scope/ui': '1' },
            devDependencies: { vite: '^6', react: '^19' },
            optionalDependencies: { fsevents: '*' },
            peerDependencies: { typescript: '*' }
        })), ['react', '@scope/ui', 'vite']);
        assert.strictEqual(declaredDependencies('{ broken'), undefined);
        assert.deepStrictEqual(declaredDependencies(pkg({ name: 'x' })), []);
    });

    it('maps scoped names to their folder', () => {
        assert.deepStrictEqual(packagePath('@scope/ui'), ['@scope', 'ui']);
        assert.deepStrictEqual(packagePath('react'), ['react']);
    });

    it('is "missing" without node_modules and uses the project package manager', () => {
        const status = checkDependencies({
            root: '/p', rootFiles: new Set(['package.json', 'pnpm-lock.yaml']),
            packageJson: pkg({ dependencies: { a: '1', b: '1' } }), isInstalled: () => false
        });
        assert.strictEqual(status.state, 'missing');
        assert.strictEqual(status.installCommand, 'pnpm install');
        assert.strictEqual(status.missingCount, 2);
        assert.ok(needsInstall(status));
        assert.strictEqual(describeMissing(status), 'node_modules is missing (2 packages declared). Click to run `pnpm install`.');
    });

    it('is "incomplete" when some packages are absent, and lists the first ones', () => {
        const names = Array.from({ length: 10 }, (_, i) => `dep${i}`);
        const status = checkDependencies({
            root: '/p', rootFiles: new Set(['package.json', 'node_modules', 'yarn.lock']),
            packageJson: pkg({ dependencies: Object.fromEntries(names.map(name => [name, '1'])) }),
            isInstalled: name => name === 'dep0'
        });
        assert.strictEqual(status.state, 'incomplete');
        assert.strictEqual(status.missingCount, 9);
        assert.deepStrictEqual(status.missing, names.slice(1, 9));
        assert.strictEqual(describeMissing(status),
            '9 of 10 packages are not installed: dep1, dep2, dep3, dep4, dep5, dep6, dep7, dep8, and 1 more. Click to run `yarn install`.');
    });

    it('is "installed" when every package is there; "none" without package.json, deps, or with Plug\'n\'Play', () => {
        const json = pkg({ dependencies: { a: '1' } });
        assert.strictEqual(checkDependencies({ root: '/p', rootFiles: new Set(['package.json', 'node_modules']), packageJson: json, isInstalled: () => true }).state, 'installed');
        assert.strictEqual(checkDependencies({ root: '/p', rootFiles: new Set(), packageJson: undefined, isInstalled: () => false }).state, 'none');
        assert.strictEqual(checkDependencies({ root: '/p', rootFiles: new Set(['package.json']), packageJson: pkg({ name: 'x' }), isInstalled: () => false }).state, 'none');
        const pnp = checkDependencies({ root: '/p', rootFiles: new Set(['package.json', '.pnp.cjs']), packageJson: json, isInstalled: () => false });
        assert.strictEqual(pnp.state, 'none');
        assert.ok(!needsInstall(pnp));
    });

    it('takes the packageManager field over the lock file', () => {
        const status = checkDependencies({
            root: '/p', rootFiles: new Set(['package.json', 'package-lock.json']),
            packageJson: pkg({ packageManager: 'bun@1.2.0', dependencies: { a: '1' } }), isInstalled: () => false
        });
        assert.strictEqual(status.installCommand, 'bun install');
    });
});
