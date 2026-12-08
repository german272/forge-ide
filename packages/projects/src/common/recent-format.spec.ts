import * as assert from 'assert';
import { matchesProjectQuery, projectAbbreviation, relativeTime, tildePath } from './recent-format.js';

describe('recent-format', () => {

    describe('relativeTime', () => {
        // Local time, so the calendar-day logic is tested independently of the machine's zone.
        const now = new Date(2026, 11, 7, 15, 0, 0).getTime();
        const at = (month: number, day: number, hours: number, minutes = 0) => new Date(2026, month, day, hours, minutes).getTime();

        it('says "now" within a minute and for future times', () => {
            assert.strictEqual(relativeTime(now - 30_000, now), 'now');
            assert.strictEqual(relativeTime(now + 5_000, now), 'now');
        });

        it('counts minutes and hours on the same day', () => {
            assert.strictEqual(relativeTime(now - 60_000, now), '1 minute ago');
            assert.strictEqual(relativeTime(now - 5 * 60_000, now), '5 minutes ago');
            assert.strictEqual(relativeTime(at(11, 7, 14, 0), now), '1 hour ago');
            assert.strictEqual(relativeTime(at(11, 7, 1, 0), now), '14 hours ago');
        });

        it('uses calendar days', () => {
            assert.strictEqual(relativeTime(at(11, 6, 23, 50), new Date(2026, 11, 7, 0, 10).getTime()), 'yesterday');
            assert.strictEqual(relativeTime(at(11, 6, 9), now), 'yesterday');
            assert.strictEqual(relativeTime(at(11, 4, 9), now), '3 days ago');
            assert.strictEqual(relativeTime(at(11, 1, 9), now), '6 days ago');
        });

        it('rounds to weeks, months and years', () => {
            assert.strictEqual(relativeTime(at(10, 30, 9), now), 'a week ago');
            assert.strictEqual(relativeTime(at(10, 16, 9), now), '3 weeks ago');
            assert.strictEqual(relativeTime(at(9, 20, 9), now), 'a month ago');
            assert.strictEqual(relativeTime(at(5, 1, 9), now), '6 months ago');
            assert.strictEqual(relativeTime(new Date(2025, 6, 1).getTime(), now), 'a year ago');
            assert.strictEqual(relativeTime(new Date(2023, 6, 1).getTime(), now), '3 years ago');
        });
    });

    describe('projectAbbreviation', () => {
        it('takes the initials of two words', () => {
            assert.strictEqual(projectAbbreviation('shop-api'), 'SA');
            assert.strictEqual(projectAbbreviation('design_system'), 'DS');
            assert.strictEqual(projectAbbreviation('forge ide'), 'FI');
            assert.strictEqual(projectAbbreviation('myProject'), 'MP');
            assert.strictEqual(projectAbbreviation('a.b.c'), 'AB');
        });

        it('takes two letters of a single word', () => {
            assert.strictEqual(projectAbbreviation('infra'), 'IN');
            assert.strictEqual(projectAbbreviation('x'), 'X');
            assert.strictEqual(projectAbbreviation('проект'), 'ПР');
        });

        it('copes with separators only', () => {
            assert.strictEqual(projectAbbreviation('---'), '?');
            assert.strictEqual(projectAbbreviation('.app'), 'AP');
        });
    });

    describe('tildePath', () => {
        it('replaces the home folder with ~', () => {
            assert.strictEqual(tildePath('/Users/me/dev/app', '/Users/me'), '~/dev/app');
            assert.strictEqual(tildePath('/Users/me', '/Users/me/'), '~');
        });

        it('respects path boundaries', () => {
            assert.strictEqual(tildePath('/Users/meow/app', '/Users/me'), '/Users/meow/app');
            assert.strictEqual(tildePath('/opt/app', '/Users/me'), '/opt/app');
            assert.strictEqual(tildePath('/opt/app', undefined), '/opt/app');
        });
    });

    describe('matchesProjectQuery', () => {
        it('matches the name or the path, case-insensitively', () => {
            assert.ok(matchesProjectQuery('', 'shop-api', '/Users/me/dev/shop-api', '/Users/me'));
            assert.ok(matchesProjectQuery('SHOP', 'shop-api', '/Users/me/dev/shop-api', '/Users/me'));
            assert.ok(matchesProjectQuery('dev/', 'shop-api', '/Users/me/dev/shop-api', '/Users/me'));
            assert.ok(matchesProjectQuery('~/dev', 'shop-api', '/Users/me/dev/shop-api', '/Users/me'));
            assert.ok(!matchesProjectQuery('infra', 'shop-api', '/Users/me/dev/shop-api', '/Users/me'));
        });
    });
});
