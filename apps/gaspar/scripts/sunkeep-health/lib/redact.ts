// Scrubs credentials and identifying details out of free text before it leaves the Pi
// or lands in a GitHub issue. pino's `redact` (in @repo/logger) only covers structured
// fields; this catches secrets that ended up inside messages (e.g. a Tesla error that
// embeds the response body) and anything logged before redaction existed.
// collect-logs.sh applies the same rules with sed on the Pi — keep the two in sync.

const SECRET_KEYS = [
	'access_token',
	'refresh_token',
	'id_token',
	'client_secret',
	'password',
	'token',
	'coulombToken',
	'coulomb_sess',
	'authorization',
	'cookie',
	'apiKey',
	'api_key',
].join('|');

const RULES: Array<[RegExp, string]> = [
	[/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'],
	[/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED_JWT]'],
	[/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED_GH_TOKEN]'],
	[/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[REDACTED_KEY]'],
	// "key":"value" — also when the JSON is itself escaped inside a string (\"key\":\"value\").
	[new RegExp(`(\\\\?"(?:${SECRET_KEYS})\\\\?"\\s*:\\s*\\\\?")[^"\\\\]+`, 'gi'), '$1[REDACTED]'],
	// key=value in query strings and form bodies.
	[new RegExp(`\\b((?:${SECRET_KEYS})=)[^&\\s"\\\\]+`, 'gi'), '$1[REDACTED]'],
	[/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]'],
];

export function redact(text: string): string {
	return RULES.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), text);
}
