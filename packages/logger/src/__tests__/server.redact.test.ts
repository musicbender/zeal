import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Exercises the journald path — the one gaspar uses on the Pi — and checks that secrets
// never reach stdout.
describe('server logger redaction', () => {
	const lines: string[] = [];
	const originalJournal = process.env.JOURNAL_STREAM;

	beforeEach(() => {
		lines.length = 0;
		delete (globalThis as Record<string | symbol, unknown>)[Symbol.for('@repo/logger/server')];
		process.env.JOURNAL_STREAM = '8:12345';
		vi.resetModules();
		vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
			lines.push(String(chunk));
			return true;
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (originalJournal === undefined) delete process.env.JOURNAL_STREAM;
		else process.env.JOURNAL_STREAM = originalJournal;
		delete (globalThis as Record<string | symbol, unknown>)[Symbol.for('@repo/logger/server')];
	});

	async function logAndRead(obj: Record<string, unknown>): Promise<Record<string, unknown>> {
		const { initLogger } = await import('../server.js');
		initLogger('redact.test').warn(obj, 'test');
		const out = lines.join('');
		return JSON.parse(out.replace(/^<\d>/, '')) as Record<string, unknown>;
	}

	it('redacts top-level and nested credential fields', async () => {
		const line = await logAndRead({
			refresh_token: 'rt-secret',
			config: { password: 'pw-secret', clientId: 'visible' },
		});
		expect(line.refresh_token).toBe('[REDACTED]');
		expect(line.config).toEqual({ password: '[REDACTED]', clientId: 'visible' });
	});

	it('redacts tokens inside an error response body', async () => {
		const err = Object.assign(new Error('ChargePoint login failed'), {
			statusCode: 401,
			body: { coulombToken: 'cp-secret', error: 'bad creds' },
		});
		const line = await logAndRead({ err });
		const body = (line.err as { body: Record<string, unknown> }).body;
		expect(body.coulombToken).toBe('[REDACTED]');
		expect(body.error).toBe('bad creds');
		expect(lines.join('')).not.toContain('cp-secret');
	});

	it('redacts authorization headers', async () => {
		const line = await logAndRead({ req: { headers: { authorization: 'Bearer abc.def' } } });
		expect((line.req as { headers: Record<string, unknown> }).headers.authorization).toBe(
			'[REDACTED]'
		);
	});
});
