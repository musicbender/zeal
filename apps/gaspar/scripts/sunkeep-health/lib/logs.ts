import { createHash } from 'node:crypto';
import { LEVEL_LABELS, type JournalEntry } from './journal.js';
import { redact } from './redact.js';
import { THRESHOLDS, type Finding } from './types.js';

export interface Fingerprint {
	id: string;
	module: string;
	level: string;
	message: string;
	errType?: string;
	errMessage?: string;
	count: number;
	firstSeen: string;
	lastSeen: string;
	longestStreak: number;
	samples: string[];
}

export type TimelineEvent =
	| 'process-start'
	| 'process-crash'
	| 'enabled-at-startup'
	| 'enabled-via-api'
	| 'disabled-via-api'
	| 'starting-disabled'
	| 'auto-disabled';

export interface TimelineEntry {
	time: string;
	event: TimelineEvent;
	detail?: string;
}

export interface LogAnalysis {
	entries: number;
	boots: number;
	processStarts: number;
	crashes: TimelineEntry[];
	timeline: TimelineEntry[];
	fingerprints: Fingerprint[];
	infoContext: Array<{ module: string; message: string; count: number }>;
	findings: Finding[];
}

/** Collapse the parts of a message that vary between otherwise-identical events. */
export function normalize(text: string): string {
	return redact(text)
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
		.replace(/\b[0-9a-f]{12,}\b/gi, '<hex>')
		.replace(/\d+(\.\d+)?/g, '<n>')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200);
}

const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString();

/** Modules that belong to sunkeep. Everything else in gaspar is ignored except crashes. */
const SUNKEEP_MODULE = /^(sunkeep\.|tesla\.)/;

const STDERR_HEADLINE = /\b\w*(Error|Exception)\b|unhandled|uncaught|FATAL/i;

interface Occurrence {
	module: string;
	level: string;
	message: string;
	errType?: string;
	errMessage?: string;
	time: number;
	raw: string;
}

function toOccurrence(e: JournalEntry): Occurrence | undefined {
	if (e.source !== 'app') return undefined;
	if (e.pino) {
		const module = e.pino.name ?? 'gaspar';
		const level = LEVEL_LABELS[e.pino.level] ?? String(e.pino.level);
		const isFatal = e.pino.level >= 60;
		if (!SUNKEEP_MODULE.test(module) && !isFatal) return undefined;
		return {
			module,
			level,
			message: e.pino.msg ?? '',
			errType: e.pino.err?.type,
			errMessage: e.pino.err?.message,
			time: e.time,
			raw: e.message,
		};
	}
	// Plain text from the process: a crash or an uncaught exception printed by Node. Stack
	// frames ("    at foo (file:1:2)") are noise; keep the headline.
	if (/^\s+at /.test(e.message) || !STDERR_HEADLINE.test(e.message)) return undefined;
	return { module: 'stderr', level: 'error', message: e.message, time: e.time, raw: e.message };
}

function longestStreak(times: number[]): number {
	let best = 0;
	let run = 0;
	let prev = -Infinity;
	for (const t of times) {
		run = t - prev <= THRESHOLDS.streakGapMs ? run + 1 : 1;
		best = Math.max(best, run);
		prev = t;
	}
	return best;
}

function buildFingerprints(entries: JournalEntry[]): Fingerprint[] {
	const groups = new Map<string, Occurrence[]>();
	for (const e of entries) {
		const occ = toOccurrence(e);
		if (!occ) continue;
		const key = [
			occ.module,
			occ.level,
			normalize(occ.message),
			occ.errType ?? '',
			normalize(occ.errMessage ?? '').slice(0, 120),
		].join('|');
		const list = groups.get(key) ?? [];
		list.push(occ);
		groups.set(key, list);
	}
	return [...groups.entries()].map(([key, list]) => {
		const first = list[0]!;
		const times = list.map((o) => o.time);
		return {
			id: `log:${shortHash(key)}`,
			module: first.module,
			level: first.level,
			message: redact(first.message).slice(0, 300),
			errType: first.errType,
			errMessage: first.errMessage ? redact(first.errMessage).slice(0, 300) : undefined,
			count: list.length,
			firstSeen: iso(times[0]!),
			lastSeen: iso(times[times.length - 1]!),
			longestStreak: longestStreak(times),
			// Spread samples across the window: first, middle, last.
			samples: [...new Set([0, Math.floor(list.length / 2), list.length - 1])]
				.slice(0, THRESHOLDS.maxSamples)
				.map((i) => redact(list[i]!.raw).slice(0, 1500)),
		};
	});
}

function buildTimeline(entries: JournalEntry[]): TimelineEntry[] {
	const timeline: TimelineEntry[] = [];
	let lastStart = -Infinity;
	for (const e of entries) {
		if (e.systemd?.event === 'started') {
			lastStart = e.time;
			timeline.push({ time: iso(e.time), event: 'process-start' });
			continue;
		}
		if (e.systemd?.event === 'exited') {
			const { exitCode, exitStatus } = e.systemd;
			// gaspar exits 0 on SIGTERM/SIGINT (main.ts). 143/130 and killed-by-TERM are also
			// normal stops; anything else (status 1, SIGKILL after a hung shutdown, a core
			// dump) is not.
			const clean =
				(exitCode === 'exited' && ['0', '143', '130', undefined].includes(exitStatus)) ||
				(exitCode === 'killed' && (exitStatus === 'TERM' || exitStatus === 'INT'));
			if (!clean) {
				timeline.push({
					time: iso(e.time),
					event: 'process-crash',
					detail: `${exitCode ?? '?'} ${exitStatus ?? '?'}`,
				});
			}
			continue;
		}
		if (e.systemd?.event === 'failed') {
			timeline.push({ time: iso(e.time), event: 'process-crash', detail: e.systemd.result });
			continue;
		}
		const msg = e.pino?.msg;
		if (!msg || e.pino?.name?.startsWith('sunkeep.') !== true) continue;
		if (msg === 'Sunkeep enabled') {
			const atStartup = e.time - lastStart <= THRESHOLDS.startupEnableMs;
			timeline.push({
				time: iso(e.time),
				event: atStartup ? 'enabled-at-startup' : 'enabled-via-api',
			});
		} else if (msg === 'Sunkeep disabled') {
			timeline.push({ time: iso(e.time), event: 'disabled-via-api' });
		} else if (msg.startsWith('Sunkeep starting disabled')) {
			timeline.push({ time: iso(e.time), event: 'starting-disabled', detail: msg });
		} else if (/Disabling sunkeep/.test(msg)) {
			timeline.push({ time: iso(e.time), event: 'auto-disabled', detail: redact(msg) });
		}
	}
	return timeline;
}

/**
 * A manual disable that a restart quietly undid: disabled via the API, then a process
 * start followed by a boot-time enable with no API enable in between.
 */
function findReenables(timeline: TimelineEntry[]): TimelineEntry[] {
	const hits: TimelineEntry[] = [];
	let manuallyDisabled = false;
	for (const t of timeline) {
		if (t.event === 'disabled-via-api') manuallyDisabled = true;
		else if (t.event === 'enabled-via-api') manuallyDisabled = false;
		else if (t.event === 'enabled-at-startup' && manuallyDisabled) {
			hits.push(t);
			manuallyDisabled = false;
		}
	}
	return hits;
}

function fingerprintFindings(fps: Fingerprint[]): Finding[] {
	const findings: Finding[] = [];
	for (const fp of fps) {
		const selfDisable = /Disabling sunkeep/.test(fp.message);
		const isError = fp.level === 'error' || fp.level === 'fatal';
		const noisyWarn =
			fp.level === 'warn' &&
			(fp.count >= THRESHOLDS.warnCount || fp.longestStreak >= THRESHOLDS.warnStreak);
		if (!isError && !noisyWarn) continue;
		findings.push({
			id: fp.id,
			rule: selfDisable ? 'self-disable' : isError ? `log-${fp.level}` : 'log-warn-repeating',
			severity: selfDisable || fp.level === 'fatal' ? 'high' : isError ? 'medium' : 'low',
			title: `${fp.module}: ${fp.message}`.slice(0, 120),
			detail:
				`${fp.count}× ${fp.level} between ${fp.firstSeen} and ${fp.lastSeen}` +
				(fp.longestStreak > 1 ? `, longest streak ${fp.longestStreak} in a row` : ''),
			evidence: { fingerprint: fp.id },
		});
	}
	return findings;
}

export function analyzeLogs(entries: JournalEntry[]): LogAnalysis {
	const fingerprints = buildFingerprints(entries);
	const timeline = buildTimeline(entries);
	const crashes = timeline.filter((t) => t.event === 'process-crash');
	const reenables = findReenables(timeline);

	const findings = fingerprintFindings(fingerprints);
	if (crashes.length > 0) {
		findings.push({
			id: 'proc:crash',
			rule: 'process-crash',
			severity: 'high',
			title: `gaspar exited abnormally ${crashes.length}× this week`,
			detail: crashes.map((c) => `${c.time} (${c.detail ?? 'unknown'})`).join(', '),
			evidence: { crashes },
		});
	}
	if (reenables.length > 0) {
		findings.push({
			id: 'timeline:reenabled-after-restart',
			rule: 'reenabled-after-restart',
			severity: 'high',
			title: 'Sunkeep re-enabled itself after a restart while manually disabled',
			detail: `Boot-time enable after an API disable at ${reenables.map((r) => r.time).join(', ')}`,
			evidence: { at: reenables.map((r) => r.time) },
		});
	}

	const rank = (fp: Fingerprint) =>
		(fp.level === 'fatal' ? 4e9 : fp.level === 'error' ? 3e9 : fp.level === 'warn' ? 2e9 : 0) +
		fp.count;
	const findingIds = new Set(findings.map((f) => f.id));
	const notable = fingerprints
		.filter((fp) => fp.level !== 'info' && fp.level !== 'debug' && fp.level !== 'trace')
		.sort((a, b) => rank(b) - rank(a));
	const kept = [
		...notable.filter((fp) => findingIds.has(fp.id)),
		...notable.filter((fp) => !findingIds.has(fp.id)).slice(0, THRESHOLDS.maxFingerprints),
	];

	return {
		entries: entries.length,
		boots: new Set(entries.map((e) => e.bootId).filter(Boolean)).size,
		processStarts: timeline.filter((t) => t.event === 'process-start').length,
		crashes,
		timeline,
		fingerprints: kept,
		infoContext: fingerprints
			.filter((fp) => fp.level === 'info')
			.sort((a, b) => b.count - a.count)
			.slice(0, THRESHOLDS.maxInfoContext)
			.map((fp) => ({ module: fp.module, message: fp.message, count: fp.count })),
		findings,
	};
}
