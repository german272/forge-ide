import * as assert from 'assert';
import { MAX_RECENT_PROJECTS, ProjectState } from './projects-protocol.js';
import { CYCLE_COMMIT_MS, NO_EFFECTS, ProjectRegistry, RegistryEffects } from './project-registry.js';
import { EMPTY_SESSION } from './session-file.js';

function createRegistry(warmLimit = 3, hibernateAfterMs = 600_000): ProjectRegistry {
    let next = 0;
    return new ProjectRegistry(() => `p${++next}`, { warmLimit, hibernateAfterMs });
}

function states(registry: ProjectRegistry): Record<string, ProjectState> {
    return Object.fromEntries(registry.projects.map(project => [project.name, project.state]));
}

function effects(partial: Partial<RegistryEffects>): RegistryEffects {
    return { hide: [], create: [], destroy: [], changed: true, ...partial };
}

/** Opens /w/<name> for every name at increasing times; returns the ids by name. */
function openAll(registry: ProjectRegistry, names: string[], start = 1000): Record<string, string> {
    const ids: Record<string, string> = {};
    names.forEach((name, index) => {
        ids[name] = registry.open(`/w/${name}`, start + index * 10).id;
    });
    return ids;
}

describe('project registry', () => {

    describe('open', () => {

        it('creates and activates a view, hides the previous active one', () => {
            const registry = createRegistry();
            const a = registry.open('/w/a', 1);
            assert.strictEqual(a.id, 'p1');
            assert.deepStrictEqual(a.effects, effects({ show: 'p1', create: ['p1'] }));
            const b = registry.open('/w/b/', 2);
            assert.deepStrictEqual(b.effects, effects({ show: 'p2', create: ['p2'], hide: ['p1'] }));
            assert.deepStrictEqual(states(registry), { a: 'warm', b: 'active' });
            assert.strictEqual(registry.get('p2')?.root, '/w/b');
            assert.strictEqual(registry.activeId, 'p2');
        });

        it('switches to an already open root instead of a duplicate', () => {
            const registry = createRegistry();
            openAll(registry, ['a', 'b']);
            const again = registry.open('/w/a/', 50);
            assert.strictEqual(again.id, 'p1');
            assert.deepStrictEqual(again.effects, effects({ show: 'p1', hide: ['p2'] }));
            assert.strictEqual(registry.projects.length, 2);
            assert.deepStrictEqual(registry.open('/w/a', 60).effects, NO_EFFECTS);
        });

        it('opens a hibernated tab without activation', () => {
            const registry = createRegistry();
            openAll(registry, ['a']);
            const b = registry.open('/w/b', 5, { activate: false, name: 'Beta' });
            assert.deepStrictEqual(b.effects, effects({}));
            assert.deepStrictEqual(states(registry), { a: 'active', Beta: 'hibernated' });
        });

        it('assigns the least used colour and keeps it when reopened from recent', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b', 'c']);
            assert.deepStrictEqual(registry.projects.map(project => project.color), ['--forge-project-1', '--forge-project-2', '--forge-project-3']);
            registry.close(ids.b, 100);
            // b is in recent and still holds colour 2.
            assert.strictEqual(registry.open('/w/d', 110).id, 'p4');
            assert.strictEqual(registry.get('p4')?.color, '--forge-project-4');
            const reopened = registry.open('/w/b', 120);
            assert.strictEqual(reopened.id, ids.b);
            assert.strictEqual(registry.get(ids.b)?.color, '--forge-project-2');
            assert.deepStrictEqual(registry.recent, []);
        });

        it('allows a single tab without a workspace', () => {
            const registry = createRegistry();
            const welcome = registry.open('', 1);
            assert.strictEqual(registry.get(welcome.id)?.name, 'Welcome');
            assert.strictEqual(registry.open('', 2).id, welcome.id);
        });
    });

    describe('activate', () => {

        it('wakes a hibernated project and clears its red dot', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b']);
            registry.hibernate(ids.a);
            assert.deepStrictEqual(registry.markFailed('/w/a/'), effects({}));
            assert.strictEqual(registry.get(ids.a)?.failed, true);
            const result = registry.activate(ids.a, 500);
            assert.deepStrictEqual(result, effects({ show: ids.a, create: [ids.a], hide: [ids.b] }));
            assert.strictEqual(registry.get(ids.a)?.failed, false);
            assert.strictEqual(registry.get(ids.a)?.lastActiveAt, 500);
        });

        it('does nothing for the active project or an unknown id', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a']);
            assert.deepStrictEqual(registry.activate(ids.a, 5), NO_EFFECTS);
            assert.deepStrictEqual(registry.activate('nope', 5), NO_EFFECTS);
        });

        it('never marks the active project as failed', () => {
            const registry = createRegistry();
            openAll(registry, ['a']);
            assert.deepStrictEqual(registry.markFailed('/w/a'), NO_EFFECTS);
            assert.deepStrictEqual(registry.markFailed('/w/unknown'), NO_EFFECTS);
        });

        it('switches by tab number', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b', 'c']);
            assert.deepStrictEqual(registry.switchTo(1, 100), effects({ show: ids.a, hide: [ids.c] }));
            assert.deepStrictEqual(registry.switchTo(4, 110), NO_EFFECTS);
            assert.deepStrictEqual(registry.switchTo(0, 110), NO_EFFECTS);
        });
    });

    describe('warm limit', () => {

        it('hibernates the least recently active warm project', () => {
            const registry = createRegistry(2);
            const ids = openAll(registry, ['a', 'b', 'c']);
            const result = registry.open('/w/d', 2000);
            assert.deepStrictEqual(result.effects, effects({ show: 'p4', create: ['p4'], hide: [ids.c], destroy: [ids.a] }));
            assert.deepStrictEqual(states(registry), { a: 'hibernated', b: 'warm', c: 'warm', d: 'active' });
        });

        it('skips busy projects and projects with unsaved editors', () => {
            const registry = createRegistry(1);
            const ids = openAll(registry, ['a', 'b']);
            registry.setFlags(ids.a, { busy: true });
            const c = registry.open('/w/c', 2000);
            // a is busy: b goes instead, even though a is older.
            assert.deepStrictEqual(c.effects.destroy, [ids.b]);
            registry.setFlags(c.id, { dirtyEditors: true });
            const d = registry.open('/w/d', 3000);
            // a busy, c dirty: both stay warm above the limit.
            assert.deepStrictEqual(d.effects.destroy, []);
            assert.deepStrictEqual(states(registry), { a: 'warm', b: 'hibernated', c: 'warm', d: 'active' });
            // Releasing the flag re-applies the limit.
            assert.deepStrictEqual(registry.setFlags(ids.a, { busy: false }), effects({ destroy: [ids.a] }));
            // Back within the limit: nothing more to do.
            assert.deepStrictEqual(registry.setFlags(c.id, { dirtyEditors: false }), NO_EFFECTS);
            assert.deepStrictEqual(states(registry), { a: 'hibernated', b: 'hibernated', c: 'warm', d: 'active' });
        });

        it('applies a new limit on configure', () => {
            const registry = createRegistry(3);
            const ids = openAll(registry, ['a', 'b', 'c', 'd']);
            assert.deepStrictEqual(registry.configure({ warmLimit: 1, hibernateAfterMs: 1000 }), effects({ destroy: [ids.a, ids.b] }));
            assert.deepStrictEqual(registry.settings, { warmLimit: 1, hibernateAfterMs: 1000 });
            assert.deepStrictEqual(registry.configure({ warmLimit: -5, hibernateAfterMs: Number.NaN }).destroy, [ids.c]);
            assert.deepStrictEqual(registry.settings, { warmLimit: 0, hibernateAfterMs: 600_000 });
        });
    });

    describe('hibernation timer', () => {

        it('hibernates projects warm for longer than hibernateAfterMs', () => {
            const registry = createRegistry(5, 1000);
            const ids = openAll(registry, ['a', 'b', 'c'], 0);
            // a warm since 10, b since 20.
            assert.deepStrictEqual(registry.tick(1009), NO_EFFECTS);
            assert.deepStrictEqual(registry.tick(1010), effects({ destroy: [ids.a] }));
            registry.setFlags(ids.b, { dirtyEditors: true });
            assert.deepStrictEqual(registry.tick(5000), NO_EFFECTS);
            assert.deepStrictEqual(states(registry), { a: 'hibernated', b: 'warm', c: 'active' });
        });

        it('is disabled with hibernateAfterMs 0', () => {
            const registry = createRegistry(5, 0);
            openAll(registry, ['a', 'b']);
            assert.deepStrictEqual(registry.tick(1e12), NO_EFFECTS);
        });

        it('hibernate() only puts warm projects to sleep', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b']);
            assert.deepStrictEqual(registry.hibernate(ids.b), NO_EFFECTS);
            assert.deepStrictEqual(registry.hibernate(ids.a), effects({ destroy: [ids.a] }));
            assert.deepStrictEqual(registry.hibernate(ids.a), NO_EFFECTS);
        });
    });

    describe('close', () => {

        it('moves the project to recent and activates the most recent other tab', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b', 'c']);
            registry.activate(ids.a, 100);
            // MRU now: a, c, b.
            const result = registry.close(ids.a, 200);
            assert.deepStrictEqual(result, effects({ destroy: [ids.a], show: ids.c }));
            assert.deepStrictEqual(registry.recent, [{ id: ids.a, name: 'a', root: '/w/a', color: '--forge-project-1', lastActiveAt: 200 }]);
            assert.strictEqual(registry.activeId, ids.c);
        });

        it('closes a hibernated tab without a view effect', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b']);
            registry.hibernate(ids.a);
            assert.deepStrictEqual(registry.close(ids.a, 10), effects({}));
            assert.strictEqual(registry.recent[0].lastActiveAt, 1000);
        });

        it('leaves no active project after the last tab and keeps welcome tabs out of recent', () => {
            const registry = createRegistry();
            const welcome = registry.open('', 1);
            assert.deepStrictEqual(registry.close(welcome.id, 2), effects({ destroy: [welcome.id] }));
            assert.strictEqual(registry.activeId, undefined);
            assert.deepStrictEqual(registry.recent, []);
            assert.deepStrictEqual(registry.close('unknown', 3), NO_EFFECTS);
        });

        it('dedupes recent by root and caps it', () => {
            const registry = createRegistry();
            for (let i = 0; i < MAX_RECENT_PROJECTS + 3; i++) {
                const { id } = registry.open(`/r/${i}`, i);
                registry.close(id, i);
            }
            assert.strictEqual(registry.recent.length, MAX_RECENT_PROJECTS);
            assert.strictEqual(registry.recent[0].root, `/r/${MAX_RECENT_PROJECTS + 2}`);
            const { id } = registry.open('/r/5', 1000);
            registry.close(id, 1001);
            assert.strictEqual(registry.recent.filter(entry => entry.root === '/r/5').length, 1);
            assert.deepStrictEqual(registry.removeRecent('/r/5/'), effects({}));
            assert.deepStrictEqual(registry.removeRecent('/r/5'), NO_EFFECTS);
        });
    });

    describe('move', () => {

        it('reorders tabs', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b', 'c']);
            assert.deepStrictEqual(registry.move(ids.c, 0), effects({}));
            assert.deepStrictEqual(registry.projects.map(project => project.name), ['c', 'a', 'b']);
            assert.deepStrictEqual(registry.move(ids.c, -3), NO_EFFECTS);
            registry.move(ids.c, 99);
            assert.deepStrictEqual(registry.projects.map(project => project.name), ['a', 'b', 'c']);
        });
    });

    describe('cycle (Ctrl+Tab)', () => {

        it('toggles between the two most recent projects on single presses', () => {
            const registry = createRegistry(5);
            const ids = openAll(registry, ['a', 'b', 'c']);
            // MRU: c, b, a
            assert.strictEqual(registry.cycle(1, 5000).show, ids.b);
            assert.strictEqual(registry.cycle(1, 7000).show, ids.c);
            assert.strictEqual(registry.cycle(1, 9000).show, ids.b);
        });

        it('walks further on fast presses and commits only the final project', () => {
            const registry = createRegistry(5);
            const ids = openAll(registry, ['a', 'b', 'c', 'd']);
            // MRU: d, c, b, a
            assert.strictEqual(registry.cycle(1, 5000).show, ids.c);
            assert.strictEqual(registry.cycle(1, 5000 + CYCLE_COMMIT_MS - 1).show, ids.b);
            assert.strictEqual(registry.cycle(1, 5000 + 2 * CYCLE_COMMIT_MS - 2).show, ids.a);
            // Pause: MRU is a, d, c, b (c and b were only passed through).
            assert.deepStrictEqual(registry.mruOrder(), [ids.a, ids.d, ids.c, ids.b]);
            assert.strictEqual(registry.cycle(1, 20_000).show, ids.d);
        });

        it('walks backwards with Ctrl+Shift+Tab and wraps around', () => {
            const registry = createRegistry(5);
            const ids = openAll(registry, ['a', 'b', 'c']);
            // MRU: c, b, a; backwards from c → a, then b.
            assert.strictEqual(registry.cycle(-1, 5000).show, ids.a);
            assert.strictEqual(registry.cycle(-1, 5100).show, ids.b);
            assert.strictEqual(registry.cycle(-1, 5200).show, ids.c);
            assert.deepStrictEqual(registry.mruOrder(), [ids.c, ids.b, ids.a]);
        });

        it('wakes hibernated projects and needs two tabs', () => {
            const registry = createRegistry(5);
            const single = createRegistry();
            openAll(single, ['a']);
            assert.deepStrictEqual(single.cycle(1, 5), NO_EFFECTS);
            const ids = openAll(registry, ['a', 'b']);
            registry.hibernate(ids.a);
            assert.deepStrictEqual(registry.cycle(1, 5000), effects({ show: ids.a, create: [ids.a], hide: [ids.b] }));
        });

        it('restarts the walk after an explicit activation', () => {
            const registry = createRegistry(5);
            const ids = openAll(registry, ['a', 'b', 'c']);
            registry.cycle(1, 5000); // → b
            registry.activate(ids.a, 5100);
            // MRU: a, b, c → next is b
            assert.strictEqual(registry.cycle(1, 5200).show, ids.b);
        });
    });

    describe('restore', () => {

        it('restores tabs with only the active one awake', () => {
            const registry = createRegistry();
            const result = registry.restore({
                version: 1,
                tabs: [
                    { id: 'x', name: 'x', root: '/w/x', color: '--forge-project-5', lastActiveAt: 10 },
                    { id: 'y', name: 'y', root: '/w/y', color: '', lastActiveAt: 20 },
                    { id: 'z', name: 'z', root: '/w/z', color: '--forge-project-1', lastActiveAt: 30 }
                ],
                activeId: 'y',
                recent: [
                    { id: 'r', name: 'r', root: '/w/r', color: '--forge-project-2', lastActiveAt: 1 },
                    { id: 'q', name: 'q', root: '/w/x', color: '--forge-project-2', lastActiveAt: 1 }
                ]
            }, 100);
            assert.deepStrictEqual(result, effects({ show: 'y', create: ['y'] }));
            assert.deepStrictEqual(states(registry), { x: 'hibernated', y: 'active', z: 'hibernated' });
            assert.strictEqual(registry.get('y')?.color, '--forge-project-3');
            assert.deepStrictEqual(registry.recent.map(entry => entry.id), ['r']);
            assert.deepStrictEqual(registry.toSession(), {
                version: 1,
                tabs: [
                    { id: 'x', name: 'x', root: '/w/x', color: '--forge-project-5', lastActiveAt: 10 },
                    { id: 'y', name: 'y', root: '/w/y', color: '--forge-project-3', lastActiveAt: 100 },
                    { id: 'z', name: 'z', root: '/w/z', color: '--forge-project-1', lastActiveAt: 30 }
                ],
                activeId: 'y',
                recent: [{ id: 'r', name: 'r', root: '/w/r', color: '--forge-project-2', lastActiveAt: 1 }]
            });
        });

        it('restores all tabs hibernated without activation', () => {
            const registry = createRegistry();
            const session = {
                version: 1,
                tabs: [{ id: 'x', name: 'x', root: '/w/x', color: '--forge-project-1', lastActiveAt: 10 }],
                activeId: 'x',
                recent: []
            };
            assert.deepStrictEqual(registry.restore(session, 100, { activate: false }), effects({}));
            assert.strictEqual(registry.activeId, undefined);
            assert.deepStrictEqual(registry.open('/w/y', 200).effects, effects({ show: 'p1', create: ['p1'] }));
            assert.deepStrictEqual(states(registry), { x: 'hibernated', y: 'active' });
        });

        it('restores an empty session to an empty registry', () => {
            const registry = createRegistry();
            assert.deepStrictEqual(registry.restore(EMPTY_SESSION, 1), effects({}));
            assert.strictEqual(registry.activeId, undefined);
        });
    });

    describe('views reset and root binding', () => {

        it('recreates only the active view after a renderer crash', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b', 'c']);
            registry.hibernate(ids.a);
            assert.deepStrictEqual(registry.resetViews(), effects({ show: ids.c, create: [ids.c], destroy: [ids.b, ids.c] }));
            assert.deepStrictEqual(states(registry), { a: 'hibernated', b: 'hibernated', c: 'active' });
        });

        it('binds the root of a welcome tab', () => {
            const registry = createRegistry();
            const welcome = registry.open('', 1);
            const other = registry.open('/w/other', 2);
            registry.close(other.id, 3);
            assert.deepStrictEqual(registry.bindRoot(welcome.id, '/w/other/'), effects({}));
            assert.strictEqual(registry.get(welcome.id)?.name, 'other');
            assert.deepStrictEqual(registry.recent, []);
            assert.deepStrictEqual(registry.bindRoot(welcome.id, '/w/other'), NO_EFFECTS);
            assert.deepStrictEqual(registry.bindRoot(welcome.id, ''), NO_EFFECTS);
        });
    });

    describe('snapshot', () => {

        it('exposes tabs, flags and recent in protocol form', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a', 'b']);
            registry.setFlags(ids.a, { busy: true, dirtyGit: true, dirtyEditors: true });
            assert.deepStrictEqual(registry.snapshot(), {
                projects: [
                    { id: ids.a, name: 'a', root: '/w/a', color: '--forge-project-1', state: 'warm', lastActiveAt: 1000, failed: false, busy: true, dirtyGit: true },
                    { id: ids.b, name: 'b', root: '/w/b', color: '--forge-project-2', state: 'active', lastActiveAt: 1010, failed: false, busy: false, dirtyGit: false }
                ],
                activeId: ids.b,
                recent: []
            });
        });

        it('reports dirtyEditors changes without a snapshot change', () => {
            const registry = createRegistry();
            const ids = openAll(registry, ['a']);
            assert.deepStrictEqual(registry.setFlags(ids.a, { dirtyEditors: true }), NO_EFFECTS);
            assert.deepStrictEqual(registry.setFlags(ids.a, { busy: true }), effects({}));
            assert.deepStrictEqual(registry.setFlags(ids.a, { busy: true }), NO_EFFECTS);
        });
    });
});
