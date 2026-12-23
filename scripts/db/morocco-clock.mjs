import { readFileSync } from 'node:fs';

export const CLOCK_TABLE = JSON.parse(readFileSync(new URL('./morocco-clock.json', import.meta.url), 'utf8'));

const UPGRADED_SERVER_VERSION = 170011;

export function nodeLocalTimes() {
  return CLOCK_TABLE.map(({ instant, zone }) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  });
}

export async function postgresLocalTimes(sql) {
  const rows = await sql`SELECT to_char(expected.instant::timestamptz AT TIME ZONE expected.zone, 'YYYY-MM-DD HH24:MI:SS') AS local
    FROM unnest(${CLOCK_TABLE.map(row => row.instant)}::text[], ${CLOCK_TABLE.map(row => row.zone)}::text[])
      WITH ORDINALITY AS expected(instant, zone, position)
    ORDER BY expected.position`;
  return rows.map(row => row.local);
}

export function clockMismatches(answers) {
  return CLOCK_TABLE.flatMap(({ zone, instant, local }, index) => answers[index] === local
    ? []
    : [{ zone, instant, expected: local, actual: answers[index] ?? null }]);
}

export function hostedClockVerdict(serverVersion, answers) {
  const mismatches = clockMismatches(answers);
  if (mismatches.length === 0) {
    return { failed: false, message: `Morocco clock check passed on PostgreSQL ${serverVersion}: ${CLOCK_TABLE.length} instants match.` };
  }
  const failed = serverVersion >= UPGRADED_SERVER_VERSION;
  const state = failed ? 'FAILED' : 'reports outdated rules (not blocking before PostgreSQL 17.11)';
  const detail = mismatches.map(row => `${row.zone} ${row.instant} expected ${row.expected}, got ${row.actual}`).join('; ');
  return { failed, message: `Morocco clock check ${state} on PostgreSQL ${serverVersion}: ${detail}.` };
}
