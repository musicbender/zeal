// Reads charging_event rows for the health check. Runs with a read-only Neon role that can
// SELECT only charging_event — never the app's DATABASE_URL, because the setting table
// holds live Tesla and ChargePoint tokens.
//
//   SUNKEEP_AUDIT_DATABASE_URL=... tsx scripts/sunkeep-health/audit-db.ts --out rows.json [--days 35]
import { neon } from '@neondatabase/serverless';
import { writeFileSync } from 'node:fs';
import { parseArgs, required } from './lib/args.js';
import type { ChargingEventRow } from './lib/db.js';

const args = parseArgs(process.argv.slice(2));
const out = required(args, 'out');
const days = Number(args.days ?? 35);

const url = process.env.SUNKEEP_AUDIT_DATABASE_URL;
if (!url) {
	console.error('SUNKEEP_AUDIT_DATABASE_URL is not set — skipping the database audit');
	process.exit(2);
}

const sql = neon(url);
const since = new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
// Timestamps are stored as UTC without a zone; format them explicitly so the runner's
// timezone can't shift them.
const iso = (col: string) => `to_char("${col}", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const rows = (await sql(
	`SELECT id, ${iso('startedAt')} AS "startedAt", ${iso('stoppedAt')} AS "stoppedAt",
	        "stopReason", "sessionId", "startAmps", "endAmps", "peakSolarKw", "energyKwh",
	        "energyEstimated", forced
	   FROM charging_event
	  WHERE "startedAt" >= $1 OR "stoppedAt" IS NULL
	  ORDER BY "startedAt"`,
	[since.replace('Z', '')]
)) as ChargingEventRow[];

writeFileSync(out, JSON.stringify(rows));
console.log(`audit-db: ${rows.length} rows`);
