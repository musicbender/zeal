import type { DbAnalysis } from './db.js';
import type { JournalEntry } from './journal.js';
import { analyzeLogs, type LogAnalysis } from './logs.js';
import type { Finding } from './types.js';

export interface Digest {
	generatedAt: string;
	window: { since: string; until: string };
	journal: {
		oldestEntry: string | null;
		coversWindow: boolean;
		entries: number;
		boots: number;
		processStarts: number;
	};
	logs: Omit<LogAnalysis, 'findings' | 'entries' | 'boots' | 'processStarts'>;
	db: DbAnalysis | null;
	findings: Finding[];
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

export function buildDigest(input: {
	entries: JournalEntry[];
	journalOldest: number | null;
	db: DbAnalysis | null;
	since: number;
	until: number;
	now?: number;
}): Digest {
	const { entries, journalOldest, db, since, until } = input;
	const inWindow = entries.filter((e) => e.time >= since && e.time < until);
	const logs = analyzeLogs(inWindow);
	// Allow an hour of slack: the oldest retained line rarely lands exactly on the boundary.
	const coversWindow = journalOldest !== null && journalOldest <= since + 60 * 60_000;

	const findings: Finding[] = [...logs.findings, ...(db?.findings ?? [])];

	if (!coversWindow) {
		findings.push({
			id: 'ops:journal-coverage',
			rule: 'journal-coverage',
			severity: 'low',
			title: 'The Pi journal does not cover the full review window',
			detail:
				journalOldest === null
					? 'No journal entries for gaspar.service were found.'
					: `Oldest retained entry is ${new Date(journalOldest).toISOString()}, window starts ${new Date(since).toISOString()}. Problems before that are invisible to this check.`,
			evidence: { oldest: journalOldest, since },
		});
	}

	const disabledAtSomePoint = logs.timeline.some((t) =>
		['disabled-via-api', 'starting-disabled', 'auto-disabled'].includes(t.event)
	);
	const autoSessions = db ? db.window.sessions - db.window.forcedSessions : null;
	if (db && autoSessions === 0 && coversWindow && !disabledAtSomePoint && inWindow.length > 0) {
		findings.push({
			id: 'sunkeep:no-sessions',
			rule: 'no-sessions-while-enabled',
			severity: 'low',
			title: 'Sunkeep was enabled all week but started no charging sessions',
			detail:
				'Could be a cloudy week, a full car, or the car being away — or a bug in the start conditions. Compare against the wait-reason log counts.',
			evidence: { infoContext: logs.infoContext },
		});
	}

	findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

	return {
		generatedAt: new Date(input.now ?? Date.now()).toISOString(),
		window: { since: new Date(since).toISOString(), until: new Date(until).toISOString() },
		journal: {
			oldestEntry: journalOldest === null ? null : new Date(journalOldest).toISOString(),
			coversWindow,
			entries: logs.entries,
			boots: logs.boots,
			processStarts: logs.processStarts,
		},
		logs: {
			crashes: logs.crashes,
			timeline: logs.timeline,
			fingerprints: logs.fingerprints,
			infoContext: logs.infoContext,
		},
		db,
		findings,
	};
}

/**
 * The weekly report posted to the tracking issue. Deliberately coarse — totals and finding
 * titles only, no timestamps or log lines — because issues on a public repo are public.
 */
export function renderReport(d: Digest, extra?: { issueLinks?: Record<string, string> }): string {
	const day = (s: string) => s.slice(0, 10);
	const lines = [
		`### Week of ${day(d.window.since)} → ${day(d.window.until)}`,
		'',
		`- Journal: ${d.journal.coversWindow ? 'covers the full week' : '⚠️ does not cover the full week'}, ${d.journal.processStarts} gaspar start(s), ${d.logs.crashes.length} crash(es)`,
	];
	if (d.db) {
		const auto = d.db.window.sessions - d.db.window.forcedSessions;
		lines.push(
			`- Charging: ${auto} automatic + ${d.db.window.forcedSessions} forced session(s), ${d.db.window.energyKwh} kWh`
		);
		lines.push(
			`- Previous weeks (sessions / kWh): ${d.db.weekly
				.slice(1)
				.map((w) => `${w.sessions} / ${w.energyKwh}`)
				.join(' · ')}`
		);
	} else {
		lines.push('- Charging: database audit unavailable this week');
	}
	lines.push('');
	if (d.findings.length === 0) {
		lines.push('No findings. ✅');
	} else {
		lines.push(`**${d.findings.length} finding(s):**`, '');
		for (const f of d.findings) {
			const link = extra?.issueLinks?.[f.id];
			lines.push(`- \`${f.severity}\` ${f.title}${link ? ` — ${link}` : ''}`);
		}
	}
	return lines.join('\n');
}
