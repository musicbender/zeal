// Applies the triage decisions to GitHub and posts the weekly report. This — not Claude —
// is the only thing that writes to GitHub: Claude runs with read-only tools and returns
// JSON; this script validates it, enforces dedupe and the new-issue cap, scrubs every body,
// and calls the REST API.
//
//   GH_TOKEN=... tsx scripts/sunkeep-health/publish.ts --digest out/digest.json --repo owner/name \
//     [--claude-output out/claude.json] [--run-url URL] [--dry-run] --plan-out out/plan.json
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
	ISSUE_LABEL,
	REPORT_LABEL,
	parseDecisions,
	planOperations,
	validateDecisions,
	type ExistingIssue,
	type Operation,
} from './lib/actions.js';
import { parseArgs, required } from './lib/args.js';
import { renderReport, type Digest } from './lib/digest.js';
import { redact } from './lib/redact.js';

const args = parseArgs(process.argv.slice(2));
const repo = required(args, 'repo');
const dryRun = args['dry-run'] === true;
const runUrl = typeof args['run-url'] === 'string' ? args['run-url'] : undefined;
const digest = JSON.parse(readFileSync(required(args, 'digest'), 'utf8')) as Digest;

function gh<T>(method: string, path: string, body?: unknown): T {
	const res = spawnSync(
		'gh',
		['api', '--method', method, path, ...(body ? ['--input', '-'] : [])],
		{
			input: body ? JSON.stringify(body) : undefined,
			encoding: 'utf8',
		}
	);
	if (res.status !== 0) throw new Error(`gh api ${method} ${path} failed: ${res.stderr}`);
	return (res.stdout ? JSON.parse(res.stdout) : undefined) as T;
}

function listIssues(label: string): ExistingIssue[] {
	const all: ExistingIssue[] = [];
	for (let page = 1; ; page++) {
		const batch = gh<Array<ExistingIssue & { pull_request?: unknown }>>(
			'GET',
			`repos/${repo}/issues?labels=${label}&state=all&per_page=100&page=${page}`
		);
		all.push(...batch.filter((i) => !i.pull_request));
		if (batch.length < 100) return all;
	}
}

function ensureLabel(name: string, color: string, description: string): void {
	const res = spawnSync('gh', ['api', `repos/${repo}/labels/${name}`], { encoding: 'utf8' });
	if (res.status === 0) return;
	gh('POST', `repos/${repo}/labels`, { name, color, description });
}

// 1. Decide what to do about each finding.
let plan: ReturnType<typeof planOperations> = { operations: [], dismissed: [], skipped: [] };
const claudeOutput = args['claude-output'];
if (digest.findings.length > 0) {
	if (typeof claudeOutput === 'string' && existsSync(claudeOutput)) {
		let raw: unknown[] = [];
		const parseErrors: string[] = [];
		try {
			raw = parseDecisions(readFileSync(claudeOutput, 'utf8'));
		} catch (err) {
			parseErrors.push(String(err));
		}
		const { decisions, skipped } = validateDecisions(raw, digest.findings);
		const existing = dryRun && !process.env.GH_TOKEN ? [] : listIssues(ISSUE_LABEL);
		plan = planOperations(decisions, existing, { runUrl });
		plan.skipped.push(...skipped, ...parseErrors.map((why) => ({ findingId: '(all)', why })));
	} else {
		plan.skipped.push(
			...digest.findings.map((f) => ({
				findingId: f.id,
				why: 'triage did not run or produced no output',
			}))
		);
	}
}

// 2. Apply.
const issueLinks: Record<string, string> = {};
const applied: Array<Operation & { url?: string }> = [];
if (!dryRun) {
	if (plan.operations.length > 0) {
		ensureLabel(ISSUE_LABEL, 'd93f0b', 'Opened by the weekly sunkeep health check');
	}
	for (const op of plan.operations) {
		if (op.type === 'create') {
			const issue = gh<{ number: number; html_url: string }>('POST', `repos/${repo}/issues`, {
				title: redact(op.title),
				body: redact(op.body),
				labels: op.labels,
			});
			issueLinks[op.findingId] = `#${issue.number}`;
			applied.push({ ...op, url: issue.html_url });
		} else {
			gh('POST', `repos/${repo}/issues/${op.issue}/comments`, { body: redact(op.body) });
			issueLinks[op.findingId] = `#${op.issue}`;
			applied.push(op);
		}
	}

	// 3. Weekly report on the tracking issue (created on first run).
	ensureLabel(REPORT_LABEL, '0e8a16', 'Weekly sunkeep health report');
	let tracker = listIssues(REPORT_LABEL).find((i) => i.state === 'open');
	if (!tracker) {
		tracker = gh<ExistingIssue>('POST', `repos/${repo}/issues`, {
			title: 'Sunkeep weekly health report',
			body: 'Each week the sunkeep health check posts a summary here. Findings get their own issues labelled `sunkeep-health`. Pin this issue to keep it handy.',
			labels: [REPORT_LABEL],
		});
	}
	const dismissedNote = plan.dismissed.length
		? `\n\n<details><summary>${plan.dismissed.length} finding(s) dismissed as noise</summary>\n\n${plan.dismissed
				.map((d) => `- \`${d.findingId}\`: ${d.reason}`)
				.join('\n')}\n</details>`
		: '';
	const skippedNote = plan.skipped.length
		? `\n\n⚠️ ${plan.skipped.length} finding(s) were not processed — see the run's encrypted results.`
		: '';
	gh('POST', `repos/${repo}/issues/${tracker.number}/comments`, {
		body: redact(
			renderReport(digest, { issueLinks }) +
				dismissedNote +
				skippedNote +
				(runUrl ? `\n\n[Workflow run](${runUrl})` : '')
		),
	});
}

writeFileSync(required(args, 'plan-out'), JSON.stringify({ dryRun, ...plan, applied }, null, 2));
// Counts only — workflow logs are public.
console.log(
	`publish: ${plan.operations.length} operation(s) planned, ${applied.length} applied, ` +
		`${plan.dismissed.length} dismissed, ${plan.skipped.length} skipped${dryRun ? ' (dry run)' : ''}`
);
