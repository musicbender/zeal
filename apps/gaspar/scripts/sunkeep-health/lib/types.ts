export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
	/** Stable across weeks — used as the dedupe key on GitHub issues. */
	id: string;
	rule: string;
	severity: Severity;
	title: string;
	detail: string;
	evidence: Record<string, unknown>;
}

/** All tunable thresholds in one place. */
export const THRESHOLDS = {
	/** Warn-level lines with the same fingerprint in the window before it's a finding. */
	warnCount: 30,
	/** Consecutive occurrences (≈ ticks) before a repeating warning is a finding. 6 ≈ 1 hour. */
	warnStreak: 6,
	/** Max gap between two occurrences for them to count as the same streak. Ticks are 10 min. */
	streakGapMs: 15 * 60_000,
	/** A startup "Sunkeep enabled" within this long after a process start is a boot-time enable. */
	startupEnableMs: 3 * 60_000,
	/** Non-forced sessions stopped with error/unknown before it's a finding. */
	dbErrorStops: 2,
	/** An event still open after this long is stuck. */
	openEventHours: 12,
	/** Sessions shorter than this count toward flapping. */
	flapMinutes: 10,
	/** Short sessions inside any 24h window before it's a finding. */
	flapCount: 5,
	/** Share of closed sessions with estimated energy before it's a finding… */
	estimatedShare: 0.5,
	/** …once at least this many sessions closed in the window. */
	estimatedMinSessions: 4,
	/** Sessions at least this long should have a positive energy reading. */
	energyCheckMinMinutes: 10,
	/** Redacted sample lines kept per fingerprint. */
	maxSamples: 3,
	/** Fingerprints listed in the digest (findings are always included). */
	maxFingerprints: 40,
	/** Info-level fingerprints listed for context. */
	maxInfoContext: 15,
} as const;
