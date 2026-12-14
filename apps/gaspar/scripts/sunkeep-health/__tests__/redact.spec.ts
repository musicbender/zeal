import { describe, expect, it } from 'vitest';
import { redact } from '../lib/redact.js';

describe('redact', () => {
	it('scrubs bearer tokens and JWTs', () => {
		expect(redact('Authorization: Bearer abc.DEF-123')).toBe('Authorization: Bearer [REDACTED]');
		expect(redact('token eyJhbGciOi.eyJzdWIiOiIx.SflKxwRJSM here')).toBe(
			'token [REDACTED_JWT] here'
		);
	});

	it('scrubs secret JSON fields, including escaped JSON inside a string', () => {
		expect(redact('{"refresh_token":"rt-1","site":"x"}')).toBe(
			'{"refresh_token":"[REDACTED]","site":"x"}'
		);
		expect(redact('{\\"password\\":\\"hunter2\\"}')).toBe('{\\"password\\":\\"[REDACTED]\\"}');
	});

	it('scrubs form/query parameters', () => {
		expect(redact('grant_type=refresh_token&refresh_token=abc123&client_id=x')).toBe(
			'grant_type=refresh_token&refresh_token=[REDACTED]&client_id=x'
		);
	});

	it('scrubs GitHub tokens, Anthropic keys and IPv4 addresses', () => {
		expect(redact('ghs_abcdefghijklmnopqrstuvwxyz123')).toBe('[REDACTED_GH_TOKEN]');
		expect(redact('sk-ant-api03-abcdefghijk')).toBe('[REDACTED_KEY]');
		expect(redact('charger at 192.168.1.100')).toBe('charger at [IP]');
	});

	it('leaves ordinary text alone', () => {
		const msg = 'Sunkeep tick failed — keeping current state and session, will retry next tick';
		expect(redact(msg)).toBe(msg);
	});
});
