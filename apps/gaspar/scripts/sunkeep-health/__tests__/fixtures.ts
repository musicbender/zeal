// Builders for journald JSON records, matching `journalctl -u gaspar.service -o json`.
export const BOOT = 'boot-a';
export const T0 = Date.parse('2026-12-01T00:00:00Z');
export const MIN = 60_000;

export function app(time: number, pino: Record<string, unknown>, prefix = '<6>'): string {
	return JSON.stringify({
		__REALTIME_TIMESTAMP: String(time * 1000),
		_BOOT_ID: BOOT,
		_PID: '4242',
		SYSLOG_IDENTIFIER: 'node',
		MESSAGE: `${prefix}${JSON.stringify({ time, ...pino })}`,
	});
}

export function text(time: number, message: string): string {
	return JSON.stringify({
		__REALTIME_TIMESTAMP: String(time * 1000),
		_BOOT_ID: BOOT,
		_PID: '4242',
		SYSLOG_IDENTIFIER: 'node',
		MESSAGE: message,
	});
}

export function systemd(time: number, message: string, extra: Record<string, string> = {}): string {
	return JSON.stringify({
		__REALTIME_TIMESTAMP: String(time * 1000),
		_BOOT_ID: BOOT,
		_PID: '1',
		SYSLOG_IDENTIFIER: 'systemd',
		MESSAGE: message,
		...extra,
	});
}

export const started = (time: number) =>
	systemd(time, 'Started gaspar.service - Gaspar API.', {
		MESSAGE_ID: '39f53479d3a045ac8e11786248231fbf',
	});

export const exited = (time: number, code: string, status: string) =>
	systemd(time, `gaspar.service: Main process exited, code=${code}, status=${status}`, {
		MESSAGE_ID: '98e322203f7a4ed290d09fe03c09fe15',
		EXIT_CODE: code,
		EXIT_STATUS: status,
	});
