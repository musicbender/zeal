// Parses `journalctl -u gaspar.service -o json` output. Each line is one journald record:
// either a line gaspar wrote (a pino JSON object, possibly with a <N> syslog prefix) or a
// systemd record about the unit (start, exit, failure).

export interface PinoLine {
	level: number;
	name?: string;
	msg?: string;
	err?: { type?: string; message?: string; statusCode?: number; [k: string]: unknown };
	[k: string]: unknown;
}

export type SystemdEvent = 'started' | 'exited' | 'failed' | 'other';

export interface JournalEntry {
	time: number; // epoch ms
	bootId?: string;
	source: 'app' | 'systemd';
	message: string;
	pino?: PinoLine;
	systemd?: { event: SystemdEvent; exitCode?: string; exitStatus?: string; result?: string };
}

// systemd catalog message IDs (see `journalctl --list-catalog`).
const MSG_UNIT_STARTED = '39f53479d3a045ac8e11786248231fbf';
const MSG_PROCESS_EXITED = '98e322203f7a4ed290d09fe03c09fe15';
const MSG_UNIT_FAILED = 'be02cf6855d2428ba40df7e9d022f03d';
const MSG_UNIT_RESULT = '7ad2d189f7e94e70a38c781354912448';

type Raw = Record<string, unknown>;

function field(raw: Raw, key: string): string | undefined {
	const v = raw[key];
	if (typeof v === 'string') return v;
	// journald emits non-UTF-8 or binary fields as byte arrays.
	if (Array.isArray(v) && v.every((b) => typeof b === 'number')) {
		return Buffer.from(v as number[]).toString('utf8');
	}
	return undefined;
}

function parsePino(message: string): PinoLine | undefined {
	const body = message.replace(/^<\d>/, '').trim();
	if (!body.startsWith('{')) return undefined;
	try {
		const parsed = JSON.parse(body) as unknown;
		if (parsed && typeof parsed === 'object' && typeof (parsed as PinoLine).level === 'number') {
			return parsed as PinoLine;
		}
	} catch {
		// Not JSON — e.g. a Node stack trace written straight to stderr.
	}
	return undefined;
}

function systemdEvent(raw: Raw, message: string): JournalEntry['systemd'] {
	const id = field(raw, 'MESSAGE_ID');
	const exitCode = field(raw, 'EXIT_CODE');
	const exitStatus = field(raw, 'EXIT_STATUS');
	const result = field(raw, 'UNIT_RESULT') ?? field(raw, 'JOB_RESULT');
	if (id === MSG_UNIT_STARTED || /^Started /.test(message)) return { event: 'started' };
	if (id === MSG_PROCESS_EXITED || /Main process exited/.test(message)) {
		return { event: 'exited', exitCode, exitStatus };
	}
	if (id === MSG_UNIT_FAILED || id === MSG_UNIT_RESULT || /Failed with result/.test(message)) {
		return { event: 'failed', result };
	}
	return { event: 'other' };
}

export function parseJournalLine(line: string): JournalEntry | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	let raw: Raw;
	try {
		raw = JSON.parse(trimmed) as Raw;
	} catch {
		return undefined;
	}
	const message = field(raw, 'MESSAGE') ?? '';
	const micros = Number(field(raw, '__REALTIME_TIMESTAMP'));
	const time = Number.isFinite(micros) ? Math.floor(micros / 1000) : NaN;
	if (!Number.isFinite(time)) return undefined;

	const isSystemd = field(raw, 'SYSLOG_IDENTIFIER') === 'systemd' || field(raw, '_PID') === '1';
	const entry: JournalEntry = {
		time,
		bootId: field(raw, '_BOOT_ID'),
		source: isSystemd ? 'systemd' : 'app',
		message,
	};
	if (isSystemd) entry.systemd = systemdEvent(raw, message);
	else entry.pino = parsePino(message);
	return entry;
}

export function parseJournal(text: string): JournalEntry[] {
	return text
		.split('\n')
		.map(parseJournalLine)
		.filter((e): e is JournalEntry => e !== undefined)
		.sort((a, b) => a.time - b.time);
}

export const LEVEL_LABELS: Record<number, string> = {
	10: 'trace',
	20: 'debug',
	30: 'info',
	40: 'warn',
	50: 'error',
	60: 'fatal',
};
