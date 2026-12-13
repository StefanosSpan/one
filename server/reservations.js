// Table reservations: the venue's booking rules and the times a guest can choose.
// Everything here is plain functions on the venue's settings, so it is used by the routes and tested on its own.
// Days are 'YYYY-MM-DD' and times 'HH:MM' in the venue's own time zone (what the guest and the staff read).
import { DEFAULT_TZ } from './menu-rules.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const SLOT_MINUTES = [15, 30, 60];
// A reservation is a request until the venue answers it; afterwards it is confirmed or declined, and on the day
// the guests arrive (arrived) or not (no_show). Guests and staff can cancel it before that.
export const RESERVATION_STATUSES = ['pending', 'confirmed', 'declined', 'cancelled', 'arrived', 'no_show'];
// Reservations that hold places at their time.
export const HOLDING = ['pending', 'confirmed', 'arrived'];

// Days ahead a guest can book at most (the staff list shows about three months of requests at a time).
export const MAX_AHEAD = 90;
export const RESERVATION_DEFAULTS = {
  enabled: false,
  auto: false, // confirm requests on their own while there is room; otherwise the staff confirm each one
  hours: [{ days: [], from: '13:00', to: '22:30' }], // when guests may arrive (the last time included)
  slot: 30, // minutes between the times offered
  maxParty: 8, // larger groups are asked to call
  capacity: 0, // guests per arrival time; 0 = no limit
  lead: 60, // minutes of notice at least
  ahead: 30, // days ahead a table can be booked
  closed: [], // dates without reservations (holidays, private events)
  note: '', // the venue's words on the booking form, e.g. how long a table is kept
};

const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** The booking rules of a venue, complete and within limits, from whatever was saved. */
export function reservationSettings(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const d = RESERVATION_DEFAULTS;
  const hours = (Array.isArray(s.hours) ? s.hours : d.hours).slice(0, 6).map((w) => {
    if (!w || typeof w !== 'object') return null;
    const days = [...new Set((Array.isArray(w.days) ? w.days : []).map(Number).filter((x) => x >= 1 && x <= 7))].sort();
    if (!TIME.test(w.from) || !TIME.test(w.to) || toMinutes(w.to) < toMinutes(w.from)) return null;
    return { days, from: w.from, to: w.to };
  }).filter(Boolean);
  return {
    enabled: !!s.enabled,
    auto: !!s.auto,
    hours,
    slot: SLOT_MINUTES.includes(Number(s.slot)) ? Number(s.slot) : d.slot,
    maxParty: int(s.maxParty, 1, 50, d.maxParty),
    capacity: int(s.capacity, 0, 2000, d.capacity),
    lead: int(s.lead, 0, 7 * 24 * 60, d.lead),
    ahead: int(s.ahead, 1, MAX_AHEAD, d.ahead),
    closed: [...new Set((Array.isArray(s.closed) ? s.closed : []).filter((x) => DAY.test(x) && validDay(x)))].sort().slice(-100),
    note: String(s.note ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, 300),
  };
}

export function validDay(day) {
  if (!DAY.test(String(day))) return false;
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export const validTime = (time) => TIME.test(String(time));

/** Today's date ('YYYY-MM-DD') in a time zone. */
export function localDay(tz = DEFAULT_TZ, date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** A date some days after another ('YYYY-MM-DD'). */
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Day of the week, 1 = Monday … 7 = Sunday. */
export function weekday(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
}

// Minutes the time zone is ahead of UTC at a moment.
export function offsetMinutes(tz, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The moment a local day and time of a time zone happen. */
export function zonedTime(day, time, tz = DEFAULT_TZ) {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, Number(time.slice(0, 2)), Number(time.slice(3)));
  // Twice, so a day when the clocks change still lands on the right hour.
  let at = guess - offsetMinutes(tz, new Date(guess)) * 60_000;
  at = guess - offsetMinutes(tz, new Date(at)) * 60_000;
  return new Date(at);
}

/** Is the day open for reservations at all (within the days ahead, not closed, with arrival hours)? */
export function dayOpen(rules, day, { tz = DEFAULT_TZ, date = new Date() } = {}) {
  if (!validDay(day)) return false;
  const today = localDay(tz, date);
  if (day < today || day > addDays(today, rules.ahead)) return false;
  if (rules.closed.includes(day)) return false;
  const wd = weekday(day);
  return rules.hours.some((w) => !w.days.length || w.days.includes(wd));
}

/** Arrival times of a day by the rules, before notice and places are taken into account. */
export function dayTimes(rules, day) {
  const wd = weekday(day);
  const set = new Set();
  for (const w of rules.hours) {
    if (w.days.length && !w.days.includes(wd)) continue;
    for (let m = toMinutes(w.from); m <= toMinutes(w.to); m += rules.slot) set.add(toTime(m));
  }
  return [...set].sort();
}

/**
 * The times a guest can choose on a day for a party, with the places left at each.
 * `booked` maps 'HH:MM' to the guests already holding places at that time.
 */
export function availableTimes(rules, day, party, { tz = DEFAULT_TZ, date = new Date(), booked = {} } = {}) {
  if (!dayOpen(rules, day, { tz, date })) return [];
  const earliest = date.getTime() + rules.lead * 60_000;
  return dayTimes(rules, day).map((time) => {
    const left = rules.capacity ? Math.max(0, rules.capacity - (Number(booked[time]) || 0)) : null;
    const soon = zonedTime(day, time, tz).getTime() < earliest;
    return { time, left, open: !soon && (left === null || left >= party) };
  }).filter((t) => !(zonedTime(day, t.time, tz).getTime() < earliest));
}

/** The next days a guest can pick (open by the rules), up to `count`. */
export function openDays(rules, { tz = DEFAULT_TZ, date = new Date(), count = MAX_AHEAD + 1 } = {}) {
  const today = localDay(tz, date);
  const out = [];
  for (let i = 0; i <= rules.ahead && out.length < count; i++) {
    const day = addDays(today, i);
    if (!dayOpen(rules, day, { tz, date })) continue;
    // Today counts only while some time is still ahead of the notice.
    if (i === 0 && !availableTimes(rules, day, 1, { tz, date }).length) continue;
    out.push(day);
  }
  return out;
}

export const cleanEmailAddress = (v) => {
  const e = String(v ?? '').trim().toLowerCase().slice(0, 120);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : '';
};
export const validPhone = (v) => /^\+?[\d\s().-]{6,20}$/.test(String(v ?? '').trim()) && String(v).replace(/\D/g, '').length >= 6;

// Day and time as people read them, in the guest's or the staff's language ('Σάβ 14 Δεκ', '20:30' / 'Sat, Dec 14', '8:30 PM').
export const LOCALES = { el: 'el-GR', en: 'en-US', de: 'de-DE', fr: 'fr-FR', it: 'it-IT', es: 'es-ES', nl: 'nl-NL', pl: 'pl-PL' };
export function dayText(day, lang = 'el') {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(LOCALES[lang] || 'en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
export function timeText(time, market = 'gr') {
  if (market !== 'us') return time;
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// E-mail to the guest when the booking is received, confirmed, declined, cancelled by the venue or moved.
export const GUEST_MAIL = {
  el: {
    pending: ['Λάβαμε το αίτημα κράτησης', 'Θα σας επιβεβαιώσουμε σύντομα.'],
    confirmed: ['Η κράτησή σας επιβεβαιώθηκε', 'Σας περιμένουμε!'],
    declined: ['Δεν μπορούμε να δεχτούμε την κράτηση', 'Λυπούμαστε, δεν υπάρχει διαθέσιμο τραπέζι για αυτή την ώρα.'],
    cancelled: ['Η κράτησή σας ακυρώθηκε', 'Η κράτηση ακυρώθηκε από το κατάστημα.'],
    moved: ['Η κράτησή σας άλλαξε', 'Δείτε τα νέα στοιχεία της κράτησης.'],
    people: (n) => `${n} ${n === 1 ? 'άτομο' : 'άτομα'}`, follow: 'Η κράτησή σας', message: 'Μήνυμα από το κατάστημα', call: 'Τηλέφωνο',
  },
  en: {
    pending: ['We received your booking request', 'We will confirm it shortly.'],
    confirmed: ['Your booking is confirmed', 'We look forward to seeing you!'],
    declined: ['We cannot accept your booking', 'Sorry, there is no table available at that time.'],
    cancelled: ['Your booking was cancelled', 'The booking was cancelled by the restaurant.'],
    moved: ['Your booking was changed', 'See the new details of your booking.'],
    people: (n) => `${n} ${n === 1 ? 'guest' : 'guests'}`, follow: 'Your booking', message: 'Message from the restaurant', call: 'Phone',
  },
};
