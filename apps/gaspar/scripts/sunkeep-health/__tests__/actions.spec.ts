import { describe, expect, it } from 'vitest';
import {
	findingIdFromBody,
	marker,
	parseDecisions,
	planOperations,
	validateDecisions,
	type Decision,
	type ExistingIssue,
} from '../lib/actions.js';
import type { Finding } from '../lib/types.js';

const finding = (id: string): Finding => ({
	id,
	rule: 'r',
	severity: 'medium',
	title: id,
	detail: '',
	evidence: {},
});
const issue = (findingId: string, body = 'Body'): Decision => ({
	findingId,
	action: 'issue',
	title: `T ${findingId}`,
	body,
});

describe('parseDecisions', () => {
	const payload = { decisions: [{ findingId: 'a', action: 'dismiss', reason: 'noise' }] };

	it('reads the claude -p JSON wrapper', () => {
		const wrapper = JSON.stringify({
			type: 'result',
			result: `Done.\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``,
		});
		expect(parseDecisions(wrapper)).toEqual(payload.decisions);
	});

	it('uses the last fenced block', () => {
		const text = `\`\`\`json\n{"decisions":[]}\n\`\`\`\nrevised:\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;
		expect(parseDecisions(text)).toEqual(payload.decisions);
	});

	it('throws on output without decisions', () => {
		expect(() => parseDecisions('I could not finish.')).toThrow();
	});
});

describe('validateDecisions', () => {
	it('drops unknown ids, duplicates and malformed entries, and reports missing ones', () => {
		const { decisions, skipped } = validateDecisions(
			[
				issue('a'),
				issue('a'),
				{ findingId: 'ghost', action: 'issue', title: 't', body: 'b' },
				{ findingId: 'b', action: 'issue', title: '', body: 'b' },
				{ findingId: 'c', action: 'explode' },
			],
			[finding('a'), finding('b'), finding('c'), finding('d')]
		);
		expect(decisions.map((d) => d.findingId)).toEqual(['a']);
		expect(skipped.map((s) => s.findingId).sort()).toEqual(['a', 'b', 'b', 'c', 'c', 'd', 'ghost']);
	});

	it('redacts secrets in issue text', () => {
		const { decisions } = validateDecisions([issue('a', 'token Bearer abc.def')], [finding('a')]);
		expect((decisions[0] as { body: string }).body).toBe('token Bearer [REDACTED]');
	});
});

describe('planOperations', () => {
	const existing = (n: number, findingId: string, state: 'open' | 'closed'): ExistingIssue => ({
		number: n,
		state,
		title: 'x',
		body: `old\n\n${marker(findingId)}`,
	});

	it('creates a labelled issue carrying the dedupe marker', () => {
		const { operations } = planOperations([issue('log:abc')], []);
		expect(operations).toHaveLength(1);
		expect(operations[0]).toMatchObject({ type: 'create', labels: ['sunkeep-health'] });
		expect(findingIdFromBody((operations[0] as { body: string }).body)).toBe('log:abc');
	});

	it('comments on an open issue for the same finding instead of duplicating', () => {
		const { operations } = planOperations([issue('log:abc')], [existing(7, 'log:abc', 'open')]);
		expect(operations[0]).toMatchObject({ type: 'comment', issue: 7 });
	});

	it('opens a new issue linking a closed one when the problem comes back', () => {
		const { operations } = planOperations([issue('log:abc')], [existing(7, 'log:abc', 'closed')]);
		expect(operations[0]).toMatchObject({ type: 'create' });
		expect((operations[0] as { body: string }).body).toContain('#7');
	});

	it('caps new issues per run; comments are not capped', () => {
		const decisions = ['a', 'b', 'c', 'd'].map((id) => issue(id));
		const { operations, skipped } = planOperations(decisions, [existing(1, 'd', 'open')], {
			maxNewIssues: 2,
		});
		expect(operations.map((o) => o.type)).toEqual(['create', 'create', 'comment']);
		expect(skipped).toEqual([{ findingId: 'c', why: 'new-issue cap (2) reached' }]);
	});

	it('records dismissals without operations', () => {
		const { operations, dismissed } = planOperations(
			[{ findingId: 'a', action: 'dismiss', reason: 'cloudy week' }],
			[]
		);
		expect(operations).toEqual([]);
		expect(dismissed).toEqual([{ findingId: 'a', reason: 'cloudy week' }]);
	});
});
