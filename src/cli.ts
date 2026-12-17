#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';
import { SOURCES, type Md26Report, type Source, type SourceStats } from './types.js';
import { assertReport, buildReport, VERSION, validateTimezone } from './report.js';
import { scan } from './scan.js';

const help = `@modeldial/wrapped ${VERSION}
Scans local logs for usage metadata only; never outputs conversation text.

Usage: modeldial-wrapped [options]
  --year <YYYY>     Report year (default: 2026)
  --tz <IANA>       Time zone (default: system local zone)
  --json            Print raw md26-v1 JSON to stdout
  --out <file>      Also write raw JSON locally (strict zero-cloud path)
  --copy            Also copy raw JSON to the system clipboard
  --sources <csv>   Select sources: ${SOURCES.join(',')}
  --verbose         Print timings and per-source counters to stderr
  --help            Show this help
  --version         Show the version
`;
interface Args { year: number; tz: string; json: boolean; out?: string; copy: boolean; sources?: Source[]; verbose: boolean }
function parseArgs(args: string[]): Args {
  const result: Args = { year: 2026, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, json: false, copy: false, verbose: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['--json', '--copy', '--verbose'].includes(arg)) {
      if (arg === '--json') result.json = true;
      if (arg === '--copy') result.copy = true;
      if (arg === '--verbose') result.verbose = true;
      continue;
    }
    if (!['--year', '--tz', '--out', '--sources'].includes(arg)) throw new Error('Unknown option; use --help');
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error('Option requires a value; use --help');
    if (arg === '--year') {
      if (!/^\d{4}$/.test(value) || Number(value) < 1970) throw new Error('Year must be a four-digit year from 1970');
      result.year = Number(value);
    } else if (arg === '--tz') result.tz = validateTimezone(value);
    else if (arg === '--out') result.out = value;
    else {
      const sources = value.split(',').map(s => s.trim());
      if (!sources.length || sources.some(s => !SOURCES.includes(s as Source))) throw new Error('Unknown source; use --help');
      result.sources = [...new Set(sources)] as Source[];
    }
  }
  return result;
}
export async function copyToClipboard(text: string): Promise<void> {
  const commands: Array<[string, string[]]> = process.platform === 'darwin' ? [['pbcopy', []]]
    : process.platform === 'win32' ? [['clip.exe', []]] : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']]];
  for (const [command, args] of commands) {
    const copied = await new Promise<boolean>(resolve => {
      const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
      child.stdin.on('error', () => {}); child.stdin.end(text);
    });
    if (copied) return;
  }
  throw new Error('Clipboard unavailable; use --out instead');
}
export function formatReport(report: Md26Report, json: boolean): string {
  assertReport(report);
  const raw = `${JSON.stringify(report, null, 2)}\n`;
  return json ? raw : `\`\`\`MD26\n${raw}\`\`\`\n`;
}

export function coverageNotice(source: Source, stats: SourceStats): string | undefined {
  const issues: string[] = [];
  if (stats.skipped > 0) issues.push(`${stats.skipped} files skipped`);
  if (stats.malformed > 0) issues.push(`${stats.malformed} malformed records`);
  for (const key of ['directory-unreadable', 'fork-parent-missing', 'fork-boundary-unresolved',
    'usage-bucket-anomaly', 'usage-timestamp-missing', 'usage-id-missing', 'usage-id-duplicate', 'session-generation-invalid', 'generation-timestamp-missing', 'protobuf-metadata-skipped', 'sqlite-unavailable', 'sqlite-read-failed', 'sqlite-unsupported-schema']) {
    if (stats.warnings[key] > 0) issues.push(`${key}=${stats.warnings[key]}`);
  }
  return issues.length ? `${source}: ${stats.records} records found; partial scan coverage (${issues.join(', ')})\n` : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(help); return; }
  if (argv.includes('--version') || argv.includes('-v')) { process.stdout.write(`${VERSION}\n`); return; }
  const args = parseArgs(argv); const start = performance.now(); let lastProgress = start;
  const result = await scan({ sources: args.sources, onProgress: args.verbose ? (source, done, total) => {
    if (performance.now() - lastProgress > 10000) {
      process.stderr.write(`${source}: ${done}/${total} files\n`); lastProgress = performance.now();
    }
  } : undefined });
  const report = buildReport(result.records, { year: args.year, tz: args.tz });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  // Validation in buildReport runs before stdout, files or the clipboard.
  if (args.out) {
    try { await writeFile(args.out, json, { mode: 0o600 }); }
    catch { throw new Error('Could not write the requested output file'); }
  }
  process.stdout.write(formatReport(report, args.json));
  for (const source of args.sources ?? SOURCES) {
    const stats = result.stats[source];
    if (args.verbose) process.stderr.write(`${source}: ${JSON.stringify(stats)}\n`);
    const notice = coverageNotice(source, stats);
    if (notice) process.stderr.write(notice);
    else if (!stats.records) process.stderr.write(`${source}: 0 records found\n`);
  }
  if (!args.json) process.stderr.write(`${report.totals.tokens.toLocaleString('en-US')} tokens · ${report.daily.length} active days · ${report.sources.join(', ') || 'no active sources'} · ${Math.round(performance.now() - start)} ms\nPrivacy: scans local logs for usage metadata only; never outputs conversation text. No uploads.\n`);
  if (args.copy) await copyToClipboard(json);
  if (args.verbose) process.stderr.write(`elapsedMs=${Math.round(performance.now() - start)} workers=${Math.min(availableParallelism(), 8)}\n`);
}

// npm exposes the bin through a symlink on Unix. Resolve it before comparing
// with ESM's canonical module URL, while keeping library imports side-effect free.
let isEntry = false;
try { isEntry = !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
catch { /* An embedding host need not provide a real script path. */ }
// EPIPE is normal when a consumer intentionally stops reading (e.g. head).
if (isEntry) {
  process.stdout.on('error', error => { if ((error as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0); });
  main().catch(error => {
    const raw = error instanceof Error ? error.message : 'Operation failed';
    const safe = raw.replace(/(?:[A-Za-z]:\\|\/)[^\s'"]+/g, '<path>');
    process.stderr.write(`modeldial-wrapped: ${safe}\n`);
    process.exitCode = 1;
  });
}
