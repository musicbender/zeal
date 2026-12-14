import { redact } from './redact.js';
import type { Finding } from './types.js';

export const ISSUE_LABEL = 'sunkeep-health';
export const REPORT_LABEL = 'sunkeep-health-report';
export const MAX_NEW_ISSUES = 5;

const MARKER_PREFIX = '<!-- sunkeep-health:finding=';
export const marker = (findingId: string) => `${MARKER_PREFIX}${findingId} -->`;

export function findingIdFromBody(body: string | null | undefined): string | undefined {
	const match = body?.match(/<!-- sunkeep-health:finding=([^\s]+) -->/);
	return match?.[1];
}

export type Decision =
	| { findingId: string; action: 'issue'; title: string; body: string }
	| { findingId: string; action: 'dismiss'; reason: string };

export interface ExistingIssue {
	number: number;
	state: 'open' | 'closed';
	title: string;
	body: string | null;
	html_url?: string;
}

export type Operation =
	| { type: 'create'; findingId: string; title: string; body: string; labels: string[] }
	| { type: 'comment'; findingId: string; issue: number; body: string };

export interface Plan {
	operations: Operation[];
	dismissed: Array<{ findingId: string; reason: string }>;
	/** Decisions dropped by validation or the new-issue cap — reported, never applied. */
	skipped: Array<{ findingId: string; why: string }>;
}

/**
 * Extracts the decisions JSON from Claude's final message. Accepts the `claude -p
 * --output-format json` wrapper, a bare JSON object, or a ```json fenced block (the last
 * one wins). Anything malformed throws — better no issues than garbage issues.
 */
export function parseDecisions(output: string): unknown[] {
	let text = output.trim();
	try {
		const wrapper = JSON.parse(text) as { result?: unknown; decisions?: unknown };
		if (Array.isArray(wrapper.decisions)) return wrapper.decisions;
		if (typeof wrapper.result === 'string') text = wrapper.result.trim();
	} catch {
		// Not a JSON document — look for a fenced block below.
	}
	const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
	const candidate = fences.length > 0 ? fences[fences.length - 1]![1]! : text;
	const parsed = JSON.parse(candidate) as { decisions?: unknown };
	if (!Array.isArray(parsed.decisions)) throw new Error('Output has no "decisions" array');
	return parsed.decisions;
}

const str = (v: unknown, max: number): string | undefined =>
	typeof v === 'string' && v.trim() ? redact(v.trim()).slice(0, max) : undefined;

export function validateDecisions(
	raw: unknown[],
	findings: Finding[]
): { decisions: Decision[]; skipped: Plan['skipped'] } {
	const known = new Set(findings.map((f) => f.id));
	const seen = new Set<string>();
	const decisions: Decision[] = [];
	const skipped: Plan['skipped'] = [];
	for (const item of raw) {
		const d = (item ?? {}) as Record<string, unknown>;
		const findingId = typeof d.findingId === 'string' ? d.findingId : '';
		if (!known.has(findingId)) {
			skipped.push({ findingId: findingId || '(missing)', why: 'unknown finding id' });
			continue;
		}
		if (seen.has(findingId)) {
			skipped.push({ findingId, why: 'duplicate decision' });
			continue;
		}
		if (d.action === 'issue') {
			const title = str(d.title, 120);
			const body = str(d.body, 20_000);
			if (!title || !body) {
				skipped.push({ findingId, why: 'issue decision without title/body' });
				continue;
			}
			decisions.push({ findingId, action: 'issue', title, body });
		} else if (d.action === 'dismiss') {
			decisions.push({ findingId, action: 'dismiss', reason: str(d.reason, 500) ?? '(no reason)' });
		} else {
			skipped.push({ findingId, why: `unknown action ${String(d.action)}` });
			continue;
		}
		seen.add(findingId);
	}
	for (const f of findings) {
		if (!seen.has(f.id)) skipped.push({ findingId: f.id, why: 'no decision returned' });
	}
	return { decisions, skipped };
}

/**
 * Turns decisions into GitHub operations. Dedupe is enforced here, not trusted to the model:
 * an open issue for the same finding gets a comment; a closed one gets a new issue that
 * links back (the problem came back).
 */
export function planOperations(
	decisions: Decision[],
	existing: ExistingIssue[],
	opts: { runUrl?: string; maxNewIssues?: number } = {}
): Omit<Plan, 'skipped'> & { skipped: Plan['skipped'] } {
	const max = opts.maxNewIssues ?? MAX_NEW_ISSUES;
	const footer = `\n\n---\n_Opened by the weekly sunkeep health check${opts.runUrl ? ` ([run](${opts.runUrl}))` : ''}. Generated with Claude Code._`;
	const byFinding = new Map<string, ExistingIssue[]>();
	for (const issue of existing) {
		const id = findingIdFromBody(issue.body);
		if (!id) continue;
		byFinding.set(id, [...(byFinding.get(id) ?? []), issue]);
	}

	const operations: Operation[] = [];
	const dismissed: Plan['dismissed'] = [];
	const skipped: Plan['skipped'] = [];
	let created = 0;
	for (const d of decisions) {
		if (d.action === 'dismiss') {
			dismissed.push({ findingId: d.findingId, reason: d.reason });
			continue;
		}
		const matches = byFinding.get(d.findingId) ?? [];
		const open = matches.find((i) => i.state === 'open');
		if (open) {
			operations.push({
				type: 'comment',
				findingId: d.findingId,
				issue: open.number,
				body: `**Seen again this week.**\n\n${d.body}${footer}`,
			});
			continue;
		}
		if (created >= max) {
			skipped.push({ findingId: d.findingId, why: `new-issue cap (${max}) reached` });
			continue;
		}
		const previous = matches.sort((a, b) => b.number - a.number)[0];
		const reopened = previous
			? `\n\n_Previously reported in #${previous.number}, which was closed — this has come back._`
			: '';
		operations.push({
			type: 'create',
			findingId: d.findingId,
			title: `[sunkeep-health] ${d.title}`.slice(0, 140),
			body: `${d.body}${reopened}${footer}\n\n${marker(d.findingId)}`,
			labels: [ISSUE_LABEL],
		});
		created++;
	}
	return { operations, dismissed, skipped };
}
