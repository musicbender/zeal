import { describe, expect, it } from 'vitest';
import { analyzeDb, type ChargingEventRow } from '../lib/db.js';
import { buildDigest, renderReport } from '../lib/digest.js';
import { parseJournal } from '../lib/journal.js';
import { app, MIN, T0 } from './fixtures.js';

const DAY = 24 * 60 * MIN;
const SINCE = T0;
const UNTIL = T0 + 8 * DAY;
const tick = (t: number) => app(t, { level: 30, name: 'sunkeep.scheduler', msg: 'tick' });
const entries = parseJournal([tick(T0 + MIN), tick(T0 + DAY)].join('\n'));
const noRows = analyzeDb([], { since: SINCE, until: UNTIL });

describe('buildDigest', () => {
	it('flags a journal that does not reach back to the window start', () => {
		const d = buildDigest({
			entries,
			journalOldest: T0 + 3 * DAY,
			db: null,
			since: SINCE,
			until: UNTIL,
		});
		expect(d.journal.coversWindow).toBe(false);
		expect(d.findings.map((f) => f.id)).toContain('ops:journal-coverage');
	});

	it('flags a week with no sessions while sunkeep stayed enabled', () => {
		const d = buildDigest({ entries, journalOldest: T0, db: noRows, since: SINCE, until: UNTIL });
		expect(d.findings.map((f) => f.id)).toEqual(['sunkeep:no-sessions']);
	});

	it('does not flag an empty week when sunkeep was disabled (grid-charging week)', () => {
		const withDisable = parseJournal(
			[
				tick(T0 + MIN),
				app(T0 + 2 * MIN, { level: 30, name: 'sunkeep.service', msg: 'Sunkeep disabled' }),
			].join('\n')
		);
		const d = buildDigest({
			entries: withDisable,
			journalOldest: T0,
			db: noRows,
			since: SINCE,
			until: UNTIL,
		});
		expect(d.findings).toEqual([]);
	});

	it('only counts forced sessions as "no sessions"', () => {
		const forced: ChargingEventRow = {
			id: 'f',
			startedAt: new Date(T0 + DAY).toISOString(),
			stoppedAt: new Date(T0 + DAY + 60 * MIN).toISOString(),
			stopReason: 'manual',
			sessionId: 1,
			startAmps: 32,
			endAmps: 32,
			peakSolarKw: 0,
			energyKwh: 10,
			energyEstimated: false,
			forced: true,
		};
		const db = analyzeDb([forced], { since: SINCE, until: UNTIL });
		const d = buildDigest({ entries, journalOldest: T0, db, since: SINCE, until: UNTIL });
		expect(d.findings.map((f) => f.id)).toEqual(['sunkeep:no-sessions']);
	});

	it('sorts findings by severity', () => {
		const lines = [
			tick(T0 + MIN),
			app(T0 + 2 * MIN, { level: 50, name: 'sunkeep.routes', msg: 'getMeta failed' }),
			app(T0 + 3 * MIN, { level: 60, name: 'main', msg: 'fatal' }),
		];
		const d = buildDigest({
			entries: parseJournal(lines.join('\n')),
			journalOldest: T0,
			db: null,
			since: SINCE,
			until: UNTIL,
		});
		expect(d.findings.map((f) => f.severity)).toEqual(['high', 'medium']);
	});
});

describe('renderReport', () => {
	it('stays coarse: no log lines or exact timestamps', () => {
		const lines = [
			tick(T0 + MIN),
			app(T0 + 2 * MIN, {
				level: 50,
				name: 'sunkeep.routes',
				msg: 'getMeta failed',
				secretish: 'raw-detail',
			}),
		];
		const d = buildDigest({
			entries: parseJournal(lines.join('\n')),
			journalOldest: T0,
			db: noRows,
			since: SINCE,
			until: UNTIL,
		});
		const md = renderReport(d, { issueLinks: { [d.findings[0]!.id]: '#12' } });
		expect(md).toContain('sunkeep.routes: getMeta failed — #12');
		expect(md).not.toContain('raw-detail');
		expect(md).not.toMatch(/T\d{2}:\d{2}/);
	});
});
