/** Offset (minutes) of a time zone from UTC at a given instant, e.g. -480 for PST. */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - at.getTime()) / 60_000);
}

/** The UTC instant of the most recent local midnight in `timeZone` (e.g. a quota reset). */
export function startOfDayInZone(now: Date, timeZone: string): Date {
  const offset = zoneOffsetMinutes(now, timeZone);
  const local = new Date(now.getTime() + offset * 60_000);
  const midnightLocalAsUtc = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  // Re-check the offset at midnight itself (it differs on daylight-saving change days).
  const guess = new Date(midnightLocalAsUtc - offset * 60_000);
  const offsetAtMidnight = zoneOffsetMinutes(guess, timeZone);
  return new Date(midnightLocalAsUtc - offsetAtMidnight * 60_000);
}
