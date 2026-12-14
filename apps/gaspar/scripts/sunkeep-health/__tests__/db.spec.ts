import { describe, expect, it } from 'vitest';
import { analyzeDb, type ChargingEventRow } from '../lib/db.js';

const DAY = 24 * 60 * 60_000;
const UNTIL = Date.parse('2026-12-08T00:00:00Z');
const SINCE = UNTIL - 8 * DAY;
let n = 0;

function row(
	startOffsetMin: number,
	minutes: number | null,
	extra: Partial<ChargingEventRow> = {}
): ChargingEventRow {
	const start = SINCE + DAY + startOffsetMin * 60_000;
	return {
		id: `evt-${n++}`,
		startedAt: new Date(start).toISOString(),
		stoppedAt: minutes === null ? null : new Date(start + minutes * 60_000).toISOString(),
		stopReason: minutes === null ? null : 'solar_dropped',
		sessionId: 1,
		startAmps: 16,
		endAmps: 16,
		peakSolarKw: 5,
		energyKwh: minutes === null ? null : 5,
		energyEstimated: false,
		forced: false,
		...extra,
	};
}

const analyze = (rows: ChargingEventRow[]) => analyzeDb(rows, { since: SINCE, until: UNTIL });
const ids = (rows: ChargingEventRow[]) => analyze(rows).findings.map((f) => f.id);

describe('analyzeDb', () => {
	it('has no findings for a normal week', () => {
		expect(ids([row(0, 120), row(DAY / 60_000, 90)])).toEqual([]);
	});

	it('flags repeated error/unknown stops, ignoring forced sessions', () => {
		expect(
			ids([row(0, 60, { stopReason: 'error' }), row(200, 60, { stopReason: 'unknown' })])
		).toEqual(['db:error-stops']);
		expect(
			ids([
				row(0, 60, { stopReason: 'error' }),
				row(200, 60, { stopReason: 'error', forced: true }),
			])
		).toEqual([]);
	});

	it('flags an event left open for more than 12h, even if forced', () => {
		expect(ids([row(0, null, { forced: true })])).toEqual(['db:open-event']);
	});

	it('does not flag a session that is open but recent', () => {
		const recent = { ...row(0, null), startedAt: new Date(UNTIL - 60 * 60_000).toISOString() };
		expect(ids([recent])).toEqual([]);
	});

	it('flags start/stop flapping within 24h', () => {
		const flaps = Array.from({ length: 5 }, (_, i) => row(i * 60, 3));
		expect(ids(flaps)).toContain('db:flapping');
		const spread = Array.from({ length: 5 }, (_, i) => row(i * 26 * 60, 3));
		expect(ids(spread)).not.toContain('db:flapping');
	});

	it('flags mostly-estimated energy and missing energy', () => {
		const est = Array.from({ length: 4 }, (_, i) => row(i * 300, 60, { energyEstimated: true }));
		expect(ids(est)).toEqual(['db:estimated-energy']);
		expect(ids([row(0, 60, { energyKwh: 0 })])).toEqual(['db:missing-energy']);
		expect(ids([row(0, 5, { energyKwh: 0 })])).toEqual([]);
	});

	it('summarises the window and previous weeks', () => {
		const old = { ...row(0, 60), startedAt: new Date(UNTIL - 10 * DAY).toISOString() };
		const a = analyze([row(0, 60), row(100, 60, { forced: true }), old]);
		expect(a.window).toMatchObject({ sessions: 2, forcedSessions: 1, energyKwh: 10 });
		expect(a.weekly).toHaveLength(5);
		expect(a.weekly[1]!.sessions).toBe(1);
	});
});
