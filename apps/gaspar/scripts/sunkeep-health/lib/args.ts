/** Minimal `--flag value` / `--switch` parser — enough for these CI scripts. */
export function parseArgs(argv: string[]): Record<string, string | true> {
	const out: Record<string, string | true> = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		if (!arg.startsWith('--')) continue;
		const next = argv[i + 1];
		if (next === undefined || next.startsWith('--')) out[arg.slice(2)] = true;
		else {
			out[arg.slice(2)] = next;
			i++;
		}
	}
	return out;
}

export function required(args: Record<string, string | true>, key: string): string {
	const v = args[key];
	if (typeof v !== 'string') throw new Error(`Missing --${key}`);
	return v;
}
