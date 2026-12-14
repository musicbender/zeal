import { describe, expect, it } from 'vitest';
import { parseJournal, parseJournalLine } from '../lib/journal.js';
import { app, exited, started, T0, text } from './fixtures.js';

describe('parseJournalLine', () => {
	it('parses a pino line with a syslog priority prefix', () => {
		const e = parseJournalLine(app(T0, { level: 40, name: 'sunkeep.service', msg: 'hi' }, '<4>'));
		expect(e).toMatchObject({
			time: T0,
			source: 'app',
			pino: { level: 40, name: 'sunkeep.service' },
		});
	});

	it('keeps non-JSON process output as plain text', () => {
		const e = parseJournalLine(text(T0, 'TypeError: boom'));
		expect(e?.pino).toBeUndefined();
		expect(e?.message).toBe('TypeError: boom');
	});

	it('decodes byte-array messages', () => {
		const line = JSON.stringify({
			__REALTIME_TIMESTAMP: String(T0 * 1000),
			_PID: '9',
			MESSAGE: [...Buffer.from('bytes!')],
		});
		expect(parseJournalLine(line)?.message).toBe('bytes!');
	});

	it('recognises systemd start and exit records', () => {
		expect(parseJournalLine(started(T0))?.systemd).toEqual({ event: 'started' });
		expect(parseJournalLine(exited(T0, 'exited', '1'))?.systemd).toMatchObject({
			event: 'exited',
			exitCode: 'exited',
			exitStatus: '1',
		});
	});

	it('skips garbage and sorts by time', () => {
		const out = parseJournal(
			['not json', app(T0 + 5, { level: 30 }), '', app(T0, { level: 30 })].join('\n')
		);
		expect(out.map((e) => e.time)).toEqual([T0, T0 + 5]);
	});
});
