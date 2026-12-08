import * as assert from 'assert';
import { PROJECT_COLORS, isProjectColor, pickProjectColor, projectColorToken } from './project-colors.js';

describe('project colours', () => {

    it('has six theme tokens', () => {
        assert.deepStrictEqual(PROJECT_COLORS, [1, 2, 3, 4, 5, 6].map(projectColorToken));
        assert.strictEqual(PROJECT_COLORS[0], '--forge-project-1');
        assert.ok(isProjectColor('--forge-project-6'));
        assert.ok(!isProjectColor('--forge-project-7'));
        assert.ok(!isProjectColor(3));
    });

    it('starts with the first token', () => {
        assert.strictEqual(pickProjectColor([]), '--forge-project-1');
    });

    it('picks the least used token, ties to the lowest index', () => {
        assert.strictEqual(pickProjectColor(['--forge-project-1', '--forge-project-2']), '--forge-project-3');
        assert.strictEqual(pickProjectColor(['--forge-project-2']), '--forge-project-1');
        const all = [...PROJECT_COLORS, '--forge-project-1', '--forge-project-3'];
        assert.strictEqual(pickProjectColor(all), '--forge-project-2');
    });

    it('ignores unknown values', () => {
        assert.strictEqual(pickProjectColor(['red', '', '--forge-project-1']), '--forge-project-2');
    });
});
