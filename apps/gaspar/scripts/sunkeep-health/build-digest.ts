// Turns the Pi's journal export (+ optional DB rows) into digest.json for triage and
// report.md for the weekly tracking issue. Prints only counts: workflow logs are public.
//
//   tsx scripts/sunkeep-health/build-digest.ts --journal journal.ndjson --journal-oldest oldest.txt \
//     [--db rows.json] --out-dir out [--days 8]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, required } from './lib/args.js';
import { analyzeDb, type ChargingEventRow } from './lib/db.js';
import { buildDigest, renderReport } from './lib/digest.js';
import { parseJournal } from './lib/journal.js';

const args = parseArgs(process.argv.slice(2));
const outDir = required(args, 'out-dir');
const days = Number(args.days ?? 8);
const until = Date.now();
const since = until - days * 24 * 60 * 60_000;

const entries = parseJournal(readFileSync(required(args, 'journal'), 'utf8'));

// `journalctl -o short-unix | head -1` → "1733000000.123456 host gaspar[123]: ..."
const oldestPath = args['journal-oldest'];
const oldestRaw =
	typeof oldestPath === 'string' && existsSync(oldestPath) ? readFileSync(oldestPath, 'utf8') : '';
const oldestSecs = Number.parseFloat(oldestRaw.trim().split(/\s+/)[0] ?? '');
const journalOldest = Number.isFinite(oldestSecs) ? Math.floor(oldestSecs * 1000) : null;

const dbPath = args.db;
const db =
	typeof dbPath === 'string' && existsSync(dbPath)
		? analyzeDb(JSON.parse(readFileSync(dbPath, 'utf8')) as ChargingEventRow[], { since, until })
		: null;

const digest = buildDigest({ entries, journalOldest, db, since, until });

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'digest.json'), JSON.stringify(digest, null, 2));
writeFileSync(join(outDir, 'report.md'), renderReport(digest));

console.log(`findings=${digest.findings.length}`);
console.log(`journal_covers_window=${digest.journal.coversWindow}`);
console.log(`db_available=${db !== null}`);
