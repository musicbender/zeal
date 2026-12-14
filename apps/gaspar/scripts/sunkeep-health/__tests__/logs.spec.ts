import { describe, expect, it } from 'vitest';
import { parseJournal } from '../lib/journal.js';
import { analyzeLogs, normalize } from '../lib/logs.js';
import { app, exited, MIN, started, T0, text } from './fixtures.js';

const analyze = (lines: string[]) => analyzeLogs(parseJournal(lines.join('\n')));
const tickFailed = (time: number, status = 503) =>
	app(time, {
		level: 40,
		name: 'sunkeep.service',
		msg: 'Sunkeep tick failed — keeping current state and session, will retry next tick',
		err: { type: 'Error', message: `Tesla live_status failed: ${status} — upstream` },
	});

describe('normalize', () => {
	it('collapses numbers and ids', () => {
		expect(normalize('HTTP 503 for 3f2b1c9e-1111-2222-3333-444455556666')).toBe(
			'HTTP <n> for <uuid>'
		);
	});
});

describe('analyzeLogs — fingerprints', () => {
	it('groups the same warning even when numbers differ', () => {
		const a = analyze([tickFailed(T0, 503), tickFailed(T0 + 10 * MIN, 504)]);
		expect(a.fingerprints).toHaveLength(1);
		expect(a.fingerprints[0]).toMatchObject({ count: 2, longestStreak: 2, level: 'warn' });
	});

	it('ignores an occasional transient warning', () => {
		const a = analyze([tickFailed(T0), tickFailed(T0 + 5 * 60 * MIN)]);
		expect(a.findings).toEqual([]);
	});

	it('flags a warning that repeats on 6 consecutive ticks', () => {
		const a = analyze(Array.from({ length: 6 }, (_, i) => tickFailed(T0 + i * 10 * MIN)));
		expect(a.findings).toHaveLength(1);
		expect(a.findings[0]).toMatchObject({ rule: 'log-warn-repeating', severity: 'low' });
	});

	it('flags a warning seen 30 times in the window even without a streak', () => {
		const a = analyze(Array.from({ length: 30 }, (_, i) => tickFailed(T0 + i * 3 * 60 * MIN)));
		expect(a.findings.map((f) => f.rule)).toEqual(['log-warn-repeating']);
	});

	it('flags every error-level sunkeep message', () => {
		const a = analyze([app(T0, { level: 50, name: 'sunkeep.routes', msg: 'getMeta failed' })]);
		expect(a.findings[0]).toMatchObject({ rule: 'log-error', severity: 'medium' });
	});

	it('treats a self-disable as high severity', () => {
		const a = analyze([
			app(T0, {
				level: 50,
				name: 'sunkeep.service',
				msg: 'Tesla refresh token invalid — PUT /sunkeep/tesla/refresh-token with a new token to recover. Disabling sunkeep.',
			}),
		]);
		expect(a.findings[0]).toMatchObject({ rule: 'self-disable', severity: 'high' });
	});

	it('ignores non-sunkeep modules unless fatal', () => {
		const a = analyze([
			app(T0, { level: 50, name: 'sensors.routes', msg: 'nope' }),
			app(T0, { level: 60, name: 'main', msg: 'crash' }),
		]);
		expect(a.fingerprints.map((f) => f.module)).toEqual(['main']);
		expect(a.findings[0]).toMatchObject({ rule: 'log-fatal', severity: 'high' });
	});

	it('captures uncaught exception headlines but not stack frames', () => {
		const a = analyze([
			text(T0, 'TypeError: Cannot read properties of undefined'),
			text(T0, '    at SunkeepService.tick (file:///app/dist/main.js:1:2)'),
		]);
		expect(a.fingerprints).toHaveLength(1);
		expect(a.fingerprints[0]).toMatchObject({ module: 'stderr', level: 'error' });
	});

	it('redacts secrets in samples', () => {
		const a = analyze([
			app(T0, {
				level: 50,
				name: 'tesla.client',
				msg: 'refresh failed',
				body: 'refresh_token=abc123',
			}),
		]);
		expect(a.fingerprints[0]!.samples.join()).not.toContain('abc123');
	});
});

describe('analyzeLogs — process and timeline', () => {
	it('flags an abnormal exit but not a clean restart', () => {
		const a = analyze([
			exited(T0, 'exited', '0'),
			started(T0 + MIN),
			exited(T0 + 60 * MIN, 'exited', '1'),
		]);
		expect(a.crashes).toHaveLength(1);
		expect(a.findings.find((f) => f.id === 'proc:crash')).toBeDefined();
		expect(a.processStarts).toBe(1);
	});

	it('treats a SIGKILL after a hung shutdown as a crash', () => {
		expect(analyze([exited(T0, 'killed', 'KILL')]).crashes).toHaveLength(1);
	});

	const enabled = (t: number) =>
		app(t, { level: 30, name: 'sunkeep.service', msg: 'Sunkeep enabled' });
	const disabled = (t: number) =>
		app(t, { level: 30, name: 'sunkeep.service', msg: 'Sunkeep disabled' });

	it('distinguishes boot-time and API enables', () => {
		const a = analyze([started(T0), enabled(T0 + 10_000), enabled(T0 + 60 * MIN)]);
		expect(a.timeline.map((t) => t.event)).toEqual([
			'process-start',
			'enabled-at-startup',
			'enabled-via-api',
		]);
	});

	it('flags a restart that undoes a manual disable', () => {
		const a = analyze([disabled(T0), started(T0 + 60 * MIN), enabled(T0 + 60 * MIN + 5_000)]);
		expect(a.findings.map((f) => f.id)).toContain('timeline:reenabled-after-restart');
	});

	it('does not flag a restart after the user re-enabled', () => {
		const a = analyze([
			disabled(T0),
			enabled(T0 + 30 * MIN),
			started(T0 + 60 * MIN),
			enabled(T0 + 60 * MIN + 5_000),
		]);
		expect(a.findings).toEqual([]);
	});
});
