import { THRESHOLDS, type Finding } from './types.js';

/** A charging_event row as the read-only audit query returns it. */
export interface ChargingEventRow {
	id: string;
	startedAt: string;
	stoppedAt: string | null;
	stopReason: string | null;
	sessionId: number | null;
	startAmps: number;
	endAmps: number | null;
	peakSolarKw: number | null;
	energyKwh: number | null;
	energyEstimated: boolean;
	forced: boolean;
}

export interface DbAnalysis {
	window: {
		sessions: number;
		forcedSessions: number;
		openSessions: number;
		energyKwh: number;
		estimatedSessions: number;
		stopReasons: Record<string, number>;
	};
	/** Totals per 7-day block, newest first; the first block is the review window. */
	weekly: Array<{ from: string; to: string; sessions: number; energyKwh: number }>;
	findings: Finding[];
}

const DAY = 24 * 60 * 60_000;
const t = (s: string) => new Date(s).getTime();
const minutes = (r: ChargingEventRow) =>
	r.stoppedAt ? (t(r.stoppedAt) - t(r.startedAt)) / 60_000 : Infinity;
const round = (n: number) => Math.round(n * 10) / 10;

export function analyzeDb(
	rows: ChargingEventRow[],
	opts: { since: number; until: number; weeks?: number }
): DbAnalysis {
	const { since, until } = opts;
	const inWindow = rows.filter((r) => t(r.startedAt) >= since && t(r.startedAt) < until);
	// Forced sessions (POST /sunkeep/charge/start) are deliberate and skip the solar policy,
	// so they're excluded from the behaviour checks. Stuck sessions are checked regardless.
	const auto = inWindow.filter((r) => !r.forced);
	const closedAuto = auto.filter((r) => r.stoppedAt !== null);
	const findings: Finding[] = [];

	const stopReasons: Record<string, number> = {};
	for (const r of inWindow) {
		const key = r.stopReason ?? (r.stoppedAt ? 'none' : 'open');
		stopReasons[key] = (stopReasons[key] ?? 0) + 1;
	}

	const errorStops = closedAuto.filter(
		(r) => r.stopReason === 'error' || r.stopReason === 'unknown'
	);
	if (errorStops.length >= THRESHOLDS.dbErrorStops) {
		findings.push({
			id: 'db:error-stops',
			rule: 'db-error-stops',
			severity: 'medium',
			title: `${errorStops.length} charging sessions ended with error/unknown`,
			detail: errorStops.map((r) => `${r.startedAt} (${r.stopReason})`).join(', '),
			evidence: { eventIds: errorStops.map((r) => r.id) },
		});
	}

	const stuck = rows.filter(
		(r) => r.stoppedAt === null && until - t(r.startedAt) > THRESHOLDS.openEventHours * 60 * 60_000
	);
	if (stuck.length > 0) {
		findings.push({
			id: 'db:open-event',
			rule: 'db-open-event',
			severity: 'high',
			title: `${stuck.length} charging event(s) still open after ${THRESHOLDS.openEventHours}h`,
			detail: stuck
				.map((r) => `${r.id} started ${r.startedAt}${r.forced ? ' (forced)' : ''}`)
				.join(', '),
			evidence: { eventIds: stuck.map((r) => r.id) },
		});
	}

	const short = closedAuto
		.filter((r) => minutes(r) < THRESHOLDS.flapMinutes)
		.map((r) => t(r.startedAt))
		.sort((a, b) => a - b);
	let worst = 0;
	let worstStart = 0;
	for (let i = 0, j = 0; j < short.length; j++) {
		while (short[j]! - short[i]! > DAY) i++;
		if (j - i + 1 > worst) {
			worst = j - i + 1;
			worstStart = short[i]!;
		}
	}
	if (worst >= THRESHOLDS.flapCount) {
		findings.push({
			id: 'db:flapping',
			rule: 'db-flapping',
			severity: 'medium',
			title: `${worst} sessions under ${THRESHOLDS.flapMinutes} min within 24h (start/stop flapping)`,
			detail: `Starting ${new Date(worstStart).toISOString()}; ${short.length} short sessions in the window`,
			evidence: { shortSessions: short.length, worstWindowCount: worst },
		});
	}

	const estimated = closedAuto.filter((r) => r.energyEstimated);
	if (
		closedAuto.length >= THRESHOLDS.estimatedMinSessions &&
		estimated.length / closedAuto.length > THRESHOLDS.estimatedShare
	) {
		findings.push({
			id: 'db:estimated-energy',
			rule: 'db-estimated-energy',
			severity: 'low',
			title: `Energy was estimated for ${estimated.length}/${closedAuto.length} sessions`,
			detail:
				'The charger meter reading is missing for most sessions; energy fell back to an estimate.',
			evidence: { estimated: estimated.length, closed: closedAuto.length },
		});
	}

	const missingEnergy = closedAuto.filter(
		(r) =>
			minutes(r) >= THRESHOLDS.energyCheckMinMinutes &&
			!r.energyEstimated &&
			(r.energyKwh === null || r.energyKwh <= 0)
	);
	if (missingEnergy.length > 0) {
		findings.push({
			id: 'db:missing-energy',
			rule: 'db-missing-energy',
			severity: 'low',
			title: `${missingEnergy.length} session(s) of ${THRESHOLDS.energyCheckMinMinutes}+ min recorded no energy`,
			detail: missingEnergy.map((r) => `${r.id} started ${r.startedAt}`).join(', '),
			evidence: { eventIds: missingEnergy.map((r) => r.id) },
		});
	}

	const weeks = opts.weeks ?? 5;
	const weekly = Array.from({ length: weeks }, (_, i) => {
		const to = until - i * 7 * DAY;
		const from = to - 7 * DAY;
		const block = rows.filter((r) => t(r.startedAt) >= from && t(r.startedAt) < to);
		return {
			from: new Date(from).toISOString(),
			to: new Date(to).toISOString(),
			sessions: block.length,
			energyKwh: round(block.reduce((sum, r) => sum + (r.energyKwh ?? 0), 0)),
		};
	});

	return {
		window: {
			sessions: inWindow.length,
			forcedSessions: inWindow.length - auto.length,
			openSessions: inWindow.filter((r) => r.stoppedAt === null).length,
			energyKwh: round(inWindow.reduce((sum, r) => sum + (r.energyKwh ?? 0), 0)),
			estimatedSessions: inWindow.filter((r) => r.energyEstimated).length,
			stopReasons,
		},
		weekly,
		findings,
	};
}
