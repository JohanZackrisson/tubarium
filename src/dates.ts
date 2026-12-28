// Turns the day headers on YouTube's history page ("Today", "Monday", "3 Dec",
// "Dec 3, 2024", Swedish too) into real dates, relative to when the sync ran.

const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  söndag: 0, måndag: 1, tisdag: 2, onsdag: 3, torsdag: 4, fredag: 5, lördag: 6,
};
const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, maj: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, okt: 9, nov: 10, dec: 11,
};
const TODAY = ['today', 'idag', 'i dag'];
const YESTERDAY = ['yesterday', 'igår', 'i går'];

/** Local calendar date as YYYY-MM-DD. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBefore(now: Date, n: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
}

export function labelToDate(label: string | undefined, now: Date): string | undefined {
  if (!label) {
    return undefined;
  }
  const text = label.trim().toLowerCase();
  if (TODAY.includes(text)) {
    return isoDate(now);
  }
  if (YESTERDAY.includes(text)) {
    return isoDate(daysBefore(now, 1));
  }
  if (text in WEEKDAYS) {
    const back = ((now.getDay() - WEEKDAYS[text] + 7) % 7) || 7;
    return isoDate(daysBefore(now, back));
  }
  let day: number | undefined;
  let month: number | undefined;
  let year: number | undefined;
  for (const tok of text.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean)) {
    if (/^\d{4}$/.test(tok)) {
      year = Number(tok);
    } else if (/^\d{1,2}$/.test(tok)) {
      day = Number(tok);
    } else if (month === undefined && tok.slice(0, 3) in MONTHS) {
      month = MONTHS[tok.slice(0, 3)];
    }
  }
  if (day === undefined || month === undefined || day < 1 || day > 31) {
    return undefined;
  }
  if (year === undefined) {
    year = now.getFullYear();
    if (new Date(year, month, day) > now) {
      year--;
    }
  }
  return isoDate(new Date(year, month, day));
}

const UNIT_MS: [RegExp, number][] = [
  [/^(s|secs?|seconds?|sekund\w*)$/, 1000],
  [/^(m|mins?|minutes?|minut\w*)$/, 60_000],
  [/^(h|hrs?|hours?|tim\w*)$/, 3_600_000],
  [/^(d|days?|dag\w*)$/, 86_400_000],
  [/^(w|wks?|weeks?|v|veck\w*)$/, 7 * 86_400_000],
  [/^(mo|mos|mths?|months?|mån\w*)$/, 30 * 86_400_000],
  [/^(y|yrs?|years?|år)$/, 365 * 86_400_000],
];

/** Estimates when something was published from "3 hours ago" / "för 3 timmar sedan", relative to `at`. */
export function agoToTime(text: string | undefined, at: number): number | undefined {
  if (!text) {
    return undefined;
  }
  const m = text.toLowerCase().match(/(\d+)\s+([a-zåäö]+)/);
  if (!m) {
    return undefined;
  }
  const unit = UNIT_MS.find(([re]) => re.test(m[2]));
  return unit ? at - Number(m[1]) * unit[1] : undefined;
}
