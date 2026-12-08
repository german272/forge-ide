import * as assert from 'assert';
import { MAX_RECENT_PROJECTS } from './projects-protocol.js';
import { EMPTY_SESSION, SessionData, parseSession, projectNameFromRoot, serializeSession } from './session-file.js';

describe('session file', () => {

    const session: SessionData = {
        version: 1,
        tabs: [
            { id: 'a', name: 'alpha', root: '/work/alpha', color: '--forge-project-1', lastActiveAt: 10 },
            { id: 'b', name: 'beta', root: '/work/beta', color: '--forge-project-2', lastActiveAt: 20 }
        ],
        activeId: 'b',
        recent: [{ id: 'c', name: 'gamma', root: '/work/gamma', color: '--forge-project-3', lastActiveAt: 5 }]
    };

    it('round-trips', () => {
        assert.deepStrictEqual(parseSession(serializeSession(session)), session);
    });

    it('tolerates garbage', () => {
        assert.deepStrictEqual(parseSession(undefined), EMPTY_SESSION);
        assert.deepStrictEqual(parseSession(''), EMPTY_SESSION);
        assert.deepStrictEqual(parseSession('{not json'), EMPTY_SESSION);
        assert.deepStrictEqual(parseSession('[1,2]'), EMPTY_SESSION);
        assert.deepStrictEqual(parseSession('null'), EMPTY_SESSION);
        assert.deepStrictEqual(parseSession('{"tabs": 3, "recent": "x"}'), EMPTY_SESSION);
    });

    it('drops invalid and duplicate entries, fills defaults', () => {
        const parsed = parseSession(JSON.stringify({
            tabs: [
                { id: 'a', root: '/work/alpha', color: 'red', lastActiveAt: -1 },
                { id: 'a', root: '/work/other' },
                { id: 'x', root: '/work/alpha' },
                { id: 'r', root: 'relative/path' },
                { root: '/no/id' },
                { id: 'w', name: '', root: '' },
                42
            ],
            activeId: 'missing',
            recent: [
                { id: 'a', root: '/work/zzz' },
                { id: 'd', root: '/work/alpha' },
                { id: 'e', root: '' },
                { id: 'f', name: 'f', root: '/work/f', color: '--forge-project-4', lastActiveAt: 3 }
            ]
        }));
        assert.deepStrictEqual(parsed.tabs, [
            { id: 'a', name: 'alpha', root: '/work/alpha', color: '', lastActiveAt: 0 },
            { id: 'w', name: 'Welcome', root: '', color: '', lastActiveAt: 0 }
        ]);
        assert.strictEqual(parsed.activeId, 'a');
        assert.deepStrictEqual(parsed.recent, [{ id: 'f', name: 'f', root: '/work/f', color: '--forge-project-4', lastActiveAt: 3 }]);
    });

    it('has no active id without tabs and caps recent', () => {
        const recent = Array.from({ length: MAX_RECENT_PROJECTS + 5 }, (_, i) => ({ id: `r${i}`, root: `/r/${i}` }));
        const parsed = parseSession(JSON.stringify({ tabs: [], activeId: 'r1', recent }));
        assert.strictEqual(parsed.activeId, undefined);
        assert.strictEqual(parsed.recent.length, MAX_RECENT_PROJECTS);
        assert.strictEqual(parsed.recent[0].id, 'r0');
    });

    it('derives project names from roots', () => {
        assert.strictEqual(projectNameFromRoot('/work/alpha'), 'alpha');
        assert.strictEqual(projectNameFromRoot('/work/alpha/'), 'alpha');
        assert.strictEqual(projectNameFromRoot('/work/app.theia-workspace'), 'app');
        assert.strictEqual(projectNameFromRoot('/work/app.code-workspace'), 'app');
        assert.strictEqual(projectNameFromRoot('/'), '/');
        assert.strictEqual(projectNameFromRoot(''), 'Welcome');
    });
});
