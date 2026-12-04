// Gregorian ↔ Hijri conversion — offline, no lookup service.
// Uses the civil (tabular) Islamic calendar: a fixed 30-year cycle of leap years
// (2,5,7,10,13,16,18,21,24,26,29), the same algorithm used by ICU's "islamic-civil"
// calendar. It is the standard approximate calendar; it can land a day off a given
// local moon-sighting, which is normal for any tabular Hijri calendar.
const HIJRI_EPOCH = 1948439.5; // Julian day of 1 Muharram 1 AH (civil/tabular)
const HIJRI_MONTHS = [
  'Muharram', 'Safar', 'Rabi al-Awwal', 'Rabi al-Thani', 'Jumada al-Awwal', 'Jumada al-Thani',
  'Rajab', 'Shaban', 'Ramadan', 'Shawwal', 'Dhu al-Qidah', 'Dhu al-Hijjah',
];

function isLeapHijriYear(year) {
  return (14 + 11 * year) % 30 < 11;
}

function gregorianToJulianDay(year, month, day) {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}

function julianDayToGregorian(jd) {
  const a = jd + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  return { year, month, day };
}

// Gregorian date (Date object or {year,month,day}, month 1-12) -> {year, month, day, monthName}
export function toHijri(date) {
  let y, m, d;
  if (date instanceof Date) { y = date.getFullYear(); m = date.getMonth() + 1; d = date.getDate(); }
  else ({ year: y, month: m, day: d } = date);
  const jd = Math.floor(gregorianToJulianDay(y, m, d)) + 0.5;
  let year = Math.floor((30 * (jd - HIJRI_EPOCH) + 10646) / 10631);
  let month, day;
  for (;;) {
    const yearStart = HIJRI_EPOCH + Math.ceil(29.5 * 0) + (year - 1) * 354 + Math.floor((3 + 11 * year) / 30);
    if (yearStart > jd) { year--; continue; }
    break;
  }
  const yearStart = HIJRI_EPOCH + (year - 1) * 354 + Math.floor((3 + 11 * year) / 30);
  let dayOfYear = Math.floor(jd - yearStart) + 1;
  month = 1;
  while (month <= 12) {
    const len = hijriMonthLength(year, month);
    if (dayOfYear <= len) break;
    dayOfYear -= len;
    month++;
  }
  day = dayOfYear;
  return { year, month, day, monthName: HIJRI_MONTHS[month - 1] };
}

function hijriMonthLength(year, month) {
  if (month === 12) return isLeapHijriYear(year) ? 30 : 29;
  return month % 2 === 1 ? 30 : 29;
}

// {year, month, day} Hijri -> Date (Gregorian)
export function toGregorian({ year, month, day }) {
  const jd = HIJRI_EPOCH - 1 + (year - 1) * 354 + Math.floor((3 + 11 * year) / 30)
    + hijriDaysBeforeMonth(year, month) + day;
  const { year: gy, month: gm, day: gd } = julianDayToGregorian(Math.floor(jd));
  return new Date(gy, gm - 1, gd);
}

function hijriDaysBeforeMonth(year, month) {
  let sum = 0;
  for (let m = 1; m < month; m++) sum += hijriMonthLength(year, m);
  return sum;
}

export function hijriMonthName(month) {
  return HIJRI_MONTHS[(month - 1 + 12) % 12];
}

export function formatHijri(h) {
  if (!h) return '';
  return `${h.day} ${hijriMonthName(h.month)} ${h.year} AH`;
}

// Parse "YYYY-MM-DD" (Hijri) or a formatted string back into {year,month,day}; null if invalid.
export function parseHijri(s) {
  const m = /^(\d{1,4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const year = +m[1], month = +m[2], day = +m[3];
  if (month < 1 || month > 12 || day < 1 || day > 30) return null;
  return { year, month, day };
}

export const HIJRI_MONTH_NAMES = HIJRI_MONTHS.slice();
