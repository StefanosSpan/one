// Table reservations: the venue's booking rules, guests booking and following their booking, the staff answering
// requests and taking bookings by phone, the notifications on the staff's phones, and the owner staying signed in
// to the admin app.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createECDH, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kalimenu-reservations-'));
process.env.DATA_DIR = dir;
if (process.env.DATABASE_URL) {
  const { openDatabase, dropAll } = await import('../server/db/adapter.js');
  const tmp = await openDatabase();
  await dropAll(tmp);
  await tmp.close();
}
const { app } = await import('../server/index.js');
const { db } = await import('../server/db.js');
const R = await import('../server/reservations.js');

let server, base, pushService, pushBase;
const cookies = {};
const received = [];
async function call(path, { method = 'GET', body, as, cookie } = {}) {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(as || cookie ? { Cookie: cookie || cookies[as] } : {}) },
    body: body ? JSON.stringify(body) : undefined, redirect: 'manual',
  });
  return { status: res.status, data: await res.json().catch(() => null), setCookie: res.headers.get('set-cookie') };
}
const settle = () => new Promise((r) => setTimeout(r, 300));

// A phone of the staff: its keys and how it reads a notification (RFC 8291).
const phone = createECDH('prime256v1');
phone.generateKeys();
const auth = randomBytes(16);
const keys = { p256dh: phone.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
function decrypt(body) {
  const salt = body.subarray(0, 16);
  const serverKey = body.subarray(21, 21 + body[20]);
  const data = body.subarray(21 + body[20]);
  const ikm = Buffer.from(hkdfSync('sha256', phone.computeSecret(serverKey), auth, Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), serverKey]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  return JSON.parse(Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).subarray(0, -1).toString());
}
const pushesTo = (path) => received.filter((p) => p.url === path).map((p) => decrypt(p.body));

before(async () => {
  pushService = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { res.writeHead(201).end(); received.push({ url: req.url, body: Buffer.concat(chunks) }); });
  }).listen(0, '127.0.0.1');
  server = app.listen(0);
  await Promise.all([new Promise((r) => server.once('listening', r)), new Promise((r) => pushService.once('listening', r))]);
  base = `http://127.0.0.1:${server.address().port}`;
  pushBase = `http://127.0.0.1:${pushService.address().port}`;
  for (const [pin, as] of [['1111', 'waiter'], ['2222', 'kitchen'], ['1234', 'admin']]) {
    cookies[as] = (await call('/api/staff/login', { method: 'POST', body: { pin } })).setCookie.split(';')[0];
  }
});
after(async () => { server.close(); pushService.close(); await db.close(); rmSync(dir, { recursive: true, force: true }); });

// ---------------------------------------------------------------------------
// The rules, on their own
// ---------------------------------------------------------------------------
test('booking rules: saved values are completed and kept within limits', () => {
  const d = R.reservationSettings(undefined);
  assert.equal(d.enabled, false);
  assert.deepEqual(d.hours, [{ days: [], from: '13:00', to: '22:30' }]);
  const s = R.reservationSettings({ enabled: 1, slot: 20, maxParty: 500, capacity: -3, lead: 'x', ahead: 0, note: ' Κρατάμε το τραπέζι 15′ ',
    hours: [{ days: [6, 7, 9, 6], from: '12:00', to: '16:00' }, { from: '23:00', to: '01:00' }, { from: '25:00', to: '26:00' }, null],
    closed: ['2026-12-25', '2026-02-30', 'nope', '2026-12-25'] });
  assert.equal(s.enabled, true);
  assert.equal(s.slot, 30); // only 15, 30 or 60
  assert.equal(s.maxParty, 50);
  assert.equal(s.capacity, 0);
  assert.equal(s.lead, 60);
  assert.equal(s.ahead, 1);
  assert.equal(s.note, 'Κρατάμε το τραπέζι 15′');
  // Windows past midnight and impossible times are dropped; days are kept once and in order.
  assert.deepEqual(s.hours, [{ days: [6, 7], from: '12:00', to: '16:00' }]);
  assert.deepEqual(s.closed, ['2026-12-25']);
});

test('booking rules: dates, week days and local times across a change of the clocks', () => {
  assert.ok(R.validDay('2028-02-29'));
  assert.ok(!R.validDay('2026-02-29'));
  assert.equal(R.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(R.weekday('2026-12-14'), 1); // Monday
  assert.equal(R.weekday('2026-12-13'), 7); // Sunday
  assert.equal(R.localDay('Europe/Athens', new Date('2026-12-13T22:30:00Z')), '2026-12-14');
  assert.equal(R.localDay('America/New_York', new Date('2026-12-14T03:00:00Z')), '2026-12-13');
  // 20:00 in Athens is 18:00 UTC in winter and 17:00 UTC in summer; the day the clocks go forward too.
  assert.equal(R.zonedTime('2026-12-14', '20:00', 'Europe/Athens').toISOString(), '2026-12-14T18:00:00.000Z');
  assert.equal(R.zonedTime('2026-07-14', '20:00', 'Europe/Athens').toISOString(), '2026-07-14T17:00:00.000Z');
  assert.equal(R.zonedTime('2026-03-29', '20:00', 'Europe/Athens').toISOString(), '2026-03-29T17:00:00.000Z');
  assert.equal(R.zonedTime('2026-11-01', '19:30', 'America/New_York').toISOString(), '2026-11-02T00:30:00.000Z');
});

test('booking rules: the times offered follow the hours, the notice and the places left', () => {
  const rules = R.reservationSettings({ enabled: true, hours: [{ days: [1, 2, 3, 4, 5], from: '19:00', to: '21:00' }, { days: [6, 7], from: '13:00', to: '14:00' }],
    slot: 30, capacity: 10, lead: 120, ahead: 10, closed: ['2026-12-16'] });
  assert.deepEqual(R.dayTimes(rules, '2026-12-14'), ['19:00', '19:30', '20:00', '20:30', '21:00']); // the last time included
  assert.deepEqual(R.dayTimes(rules, '2026-12-19'), ['13:00', '13:30', '14:00']);
  // Monday 14 December, 18:15 in Athens: with two hours' notice the first time left is 20:30.
  const date = new Date('2026-12-14T16:15:00Z');
  const times = R.availableTimes(rules, '2026-12-14', 4, { tz: 'Europe/Athens', date, booked: { '21:00': 8 } });
  assert.deepEqual(times.map((t) => [t.time, t.open, t.left]), [['20:30', true, 10], ['21:00', false, 2]]);
  // Closed dates, days past the limit and days before today have no times.
  assert.deepEqual(R.availableTimes(rules, '2026-12-16', 2, { tz: 'Europe/Athens', date }), []);
  assert.deepEqual(R.availableTimes(rules, '2026-12-30', 2, { tz: 'Europe/Athens', date }), []);
  assert.deepEqual(R.availableTimes(rules, '2026-12-13', 2, { tz: 'Europe/Athens', date }), []);
  const days = R.openDays(rules, { tz: 'Europe/Athens', date });
  assert.equal(days[0], '2026-12-14');
  assert.ok(!days.includes('2026-12-16'));
  assert.equal(days.at(-1), '2026-12-24');
  // Late in the evening today is no longer offered.
  assert.equal(R.openDays(rules, { tz: 'Europe/Athens', date: new Date('2026-12-14T19:30:00Z') })[0], '2026-12-15');
});

// ---------------------------------------------------------------------------
// Guests and staff
// ---------------------------------------------------------------------------
let day; // a day the demo takes bookings, after today
const book = (body) => call('/api/public/menu/demo/booking', { method: 'POST', body: { day, time: '20:00', party: 2, name: 'Μαρία Π.', phone: '6912345678', lang: 'el', ...body } });

test('the demo takes reservations; they are off once the owner switches them off, and only the owner can', async () => {
  const demo = (await call('/api/public/menu/demo/booking')).data;
  assert.equal(demo.enabled, true);
  assert.equal(demo.restaurant.name, 'Ταβέρνα στο Λιμάνι');
  const sample = (await call(`/api/staff/reservations?from=${demo.today}&to=${R.addDays(demo.today, 1)}`, { as: 'waiter' })).data;
  assert.equal(sample.list.length, 6);
  assert.equal(sample.pending, 2);
  assert.equal((await call('/api/admin/settings', { method: 'PUT', as: 'waiter', body: { reservations: { enabled: false } } })).status, 403);
  const off = await call('/api/admin/settings', { method: 'PUT', as: 'admin', body: { reservations: { enabled: false } } });
  assert.equal(off.status, 200);
  // Switching off keeps the rest of the rules.
  assert.equal(off.data.reservations.capacity, 24);
  assert.equal(off.data.reservations.hours.length, 2);
  assert.equal((await call('/api/public/menu/demo/booking')).data.enabled, false);
  assert.equal((await book({ day: demo.days[1] })).status, 403);
  assert.equal((await call('/api/public/menu/demo')).data.bookingPage, '');
  assert.equal((await call('/api/staff/overview', { as: 'waiter' })).data.reservations, null);
  const saved = await call('/api/admin/settings', { method: 'PUT', as: 'admin', body: { reservations: {
    enabled: true, auto: false, hours: [{ days: [], from: '12:00', to: '23:00' }], slot: 30, maxParty: 6, capacity: 8, lead: 0, ahead: 14 } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.reservations.capacity, 8);
  assert.match(saved.data.bookingUrl, /\/m\/demo\/book$/);
  const on = (await call('/api/public/menu/demo/booking')).data;
  assert.equal(on.enabled, true);
  assert.equal(on.rules.maxParty, 6);
  // A day without the demo's own bookings.
  day = on.days.find((d) => d >= R.addDays(on.today, 3));
  assert.ok(day);
  assert.equal((await call('/api/public/menu/demo')).data.bookingPage, '/m/demo/book');
});

test('the booking page and the guest\'s booking are served on the venue\'s pages', async () => {
  for (const path of ['/m/demo/book']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<html/);
  }
});

let maria;
test('a guest books a table: checked, held, and followed with its own link', async () => {
  for (const [body, error] of [[{ name: 'Μ' }, 'bad_contact'], [{ phone: '12' }, 'bad_contact'], [{ party: 7 }, 'party_too_large'],
    [{ party: 0 }, 'bad_party'], [{ time: '25:00' }, 'bad_time'], [{ day: '2026-02-30' }, 'bad_time'], [{ time: '23:30' }, 'time_unavailable'],
    [{ time: '20:10' }, 'time_unavailable'], [{ email: 'not-an-email' }, 'bad_email']]) {
    const r = await book(body);
    assert.equal(r.data?.error, error, JSON.stringify(body));
  }
  const r = await book({ party: 5, email: 'maria@example.com', note: 'Παιδικό καρεκλάκι', guestId: 'phone-of-maria' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.status, 'pending');
  assert.match(r.data.url, /^\/b\/[\w-]{16}$/);
  maria = r.data;
  // The same device cannot hold two tables the same day (checked by device, so the form never tells who is booked);
  // the places left are taken into account.
  assert.equal((await book({ time: '21:00', guestId: 'phone-of-maria' })).data.error, 'already_booked');
  assert.equal((await book({ party: 4, phone: '6900000001' })).data.error, 'time_full');
  const times = (await call(`/api/public/menu/demo/booking/times?day=${day}&party=4`)).data.times;
  assert.deepEqual(times.find((t) => t.time === '20:00'), { time: '20:00', open: false });
  assert.deepEqual(times.find((t) => t.time === '20:30'), { time: '20:30', open: true });
  assert.equal((await book({ party: 3, phone: '6900000001' })).status, 201);
  // The guest sees the booking with the link, never the phone or the e-mail.
  const seen = (await call(`/api/public/booking/${maria.code}`)).data;
  assert.equal(seen.status, 'pending');
  assert.equal(seen.party, 5);
  assert.equal(seen.canCancel, true);
  assert.match(seen.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(seen.phone, undefined);
  assert.equal(seen.email, undefined);
  assert.equal((await call('/api/public/booking/not-a-code')).status, 404);
  const page = await fetch(`${base}${maria.url}`);
  assert.equal(page.status, 200);
});

test('the staff see the requests, answer them, and take bookings by phone; the kitchen does not', async () => {
  assert.equal((await call('/api/staff/reservations', { as: 'kitchen' })).status, 403);
  assert.equal((await call('/api/staff/reservations')).status, 401);
  const list = (await call(`/api/staff/reservations?from=${day}`, { as: 'waiter' })).data;
  assert.equal(list.list.length, 2);
  assert.equal(list.list.filter((x) => x.status === 'pending').length, 2);
  assert.equal(list.pending, 4); // with the demo's own two requests
  const r = list.list.find((x) => x.code === maria.code);
  // The demo's PINs are public: it keeps only the last digits of a visitor's phone, and no e-mail.
  assert.equal(r.phone, '000 0000 678');
  assert.equal(r.email, '');
  assert.equal(r.note, 'Παιδικό καρεκλάκι');
  // The waiter screen lists the requests still waiting for an answer; the kitchen screen gets no reservations.
  const overview = (await call('/api/staff/overview', { as: 'waiter' })).data.reservations;
  assert.ok(overview.list.some((x) => x.code === maria.code && x.status === 'pending'));
  assert.equal(overview.pending, overview.list.filter((x) => x.status === 'pending').length);
  assert.equal((await call('/api/staff/overview', { as: 'kitchen' })).data.reservations, null);
  const tables = (await call('/api/admin/tables', { as: 'admin' })).data;
  const ok = await call(`/api/staff/reservations/${r.id}`, { method: 'PUT', as: 'waiter', body: { status: 'confirmed', tableId: tables[2].id } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.status, 'confirmed');
  assert.equal(ok.data.tableLabel, tables[2].label);
  assert.equal(ok.data.handledBy, 'Σερβιτόρος');
  assert.equal((await call(`/api/public/booking/${maria.code}`)).data.status, 'confirmed');
  assert.equal((await call(`/api/staff/reservations/${r.id}`, { method: 'PUT', as: 'waiter', body: { status: 'eaten' } })).status, 400);
  assert.equal((await call(`/api/staff/reservations/${r.id}`, { method: 'PUT', as: 'waiter', body: { tableId: 999999 } })).status, 404);
  assert.equal((await call('/api/staff/reservations/999999', { method: 'PUT', as: 'waiter', body: { status: 'confirmed' } })).status, 404);
  // A booking by phone: confirmed at once, even when the time is full.
  const phoned = await call('/api/staff/reservations', { method: 'POST', as: 'waiter', body: { day, time: '20:00', party: 4, name: 'Παπαδόπουλος' } });
  assert.equal(phoned.status, 201, JSON.stringify(phoned.data));
  assert.deepEqual([phoned.data.status, phoned.data.source], ['confirmed', 'staff']);
  assert.equal((await call('/api/staff/reservations', { method: 'POST', as: 'waiter', body: { day, time: '20:00', party: 4, name: 'Χ' } })).status, 400);
});

test('the guest cancels; a declined booking cannot be cancelled again', async () => {
  const c = await call(`/api/public/booking/${maria.code}/cancel`, { method: 'POST' });
  assert.deepEqual([c.status, c.data.status], [200, 'cancelled']);
  assert.equal((await call(`/api/public/booking/${maria.code}`)).data.canCancel, false);
  // The places are free again.
  assert.equal((await book({ party: 5, phone: '6900000002', time: '20:00' })).data.error, 'time_full'); // 3 + 4 by phone hold 7 of 8
  assert.equal((await book({ party: 1, phone: '6900000002', time: '20:00' })).status, 201);
  const other = (await call(`/api/staff/reservations?from=${day}`, { as: 'waiter' })).data.list.find((x) => x.phone === '000 0000 001');
  await call(`/api/staff/reservations/${other.id}`, { method: 'PUT', as: 'waiter', body: { status: 'declined', reply: 'Είμαστε γεμάτοι' } });
  const seen = (await call(`/api/public/booking/${other.code}`)).data;
  assert.deepEqual([seen.status, seen.reply, seen.canCancel], ['declined', 'Είμαστε γεμάτοι', false]);
  assert.equal((await call(`/api/public/booking/${other.code}/cancel`, { method: 'POST' })).status, 409);
});

test('with automatic confirmation the booking is confirmed at once', async () => {
  await call('/api/admin/settings', { method: 'PUT', as: 'admin', body: { reservations: { ...(await call('/api/admin/settings', { as: 'admin' })).data.reservations, auto: true } } });
  const r = await book({ time: '13:00', phone: '6900000003' });
  assert.deepEqual([r.status, r.data.status], [201, 'confirmed']);
});

// ---------------------------------------------------------------------------
// Notifications and the admin app
// ---------------------------------------------------------------------------
test('the admin app chooses what it is notified about; the waiter\'s phone gets the requests', async () => {
  const admin = await call('/api/staff/push', { method: 'POST', as: 'admin', body: { endpoint: `${pushBase}/admin`, keys, topics: ['reservations', 'nonsense'] } });
  assert.deepEqual([admin.status, admin.data.topics], [201, ['reservations']]);
  assert.equal(pushesTo('/admin')[0].url, '/staff/admin');
  assert.deepEqual((await call(`/api/staff/push?endpoint=${encodeURIComponent(`${pushBase}/admin`)}`, { as: 'admin' })).data.topics, ['reservations']);
  // Opening the waiter screen on the same phone keeps the admin app's choice.
  await call('/api/staff/push', { method: 'POST', as: 'admin', body: { endpoint: `${pushBase}/admin`, keys } });
  assert.deepEqual((await call(`/api/staff/push?endpoint=${encodeURIComponent(`${pushBase}/admin`)}`, { as: 'admin' })).data.topics, ['reservations']);
  await call('/api/staff/push', { method: 'POST', as: 'waiter', body: { endpoint: `${pushBase}/waiter`, keys } });
  assert.equal((await call(`/api/staff/push?endpoint=${encodeURIComponent(`${pushBase}/waiter`)}`, { as: 'waiter' })).data.topics, null);
  // A topic choice made with a PIN lasts a shift; only the owner's e-mail login keeps the phone for 30 days.
  assert.equal(Number((await db.get('SELECT account_id FROM push_subscriptions WHERE endpoint = ?', [`${pushBase}/admin`])).account_id), 0);

  await call('/api/admin/settings', { method: 'PUT', as: 'admin', body: { reservations: { ...(await call('/api/admin/settings', { as: 'admin' })).data.reservations, auto: false } } });
  const r = await book({ time: '21:30', party: 2, phone: '6900000004', name: 'Νίκος' });
  assert.equal(r.status, 201);
  await settle();
  const toAdmin = pushesTo('/admin').at(-1);
  assert.match(toAdmin.title, /^Αίτημα κράτησης · 2 άτομα$/);
  assert.match(toAdmin.body, /21:30 · 2 άτομα · Νίκος · περιμένει επιβεβαίωση$/);
  assert.equal(toAdmin.url, '/staff/admin?tab=reservations');
  assert.equal(pushesTo('/waiter').at(-1).url, '/staff/waiter');
  assert.match(pushesTo('/waiter').at(-1).title, /^Αίτημα κράτησης/);
  // A guest's call goes to the waiter, not to the admin app that did not ask for calls.
  const adminCount = pushesTo('/admin').length;
  const tables = (await call('/api/admin/tables', { as: 'admin' })).data;
  await call(`/api/public/table/${tables[4].token}/calls`, { method: 'POST', body: { type: 'waiter' } });
  await settle();
  assert.match(pushesTo('/waiter').at(-1).title, /^Κλήση/);
  assert.equal(pushesTo('/admin').length, adminCount);
  // The admin app asks for reviews too: a rating reaches it.
  await call('/api/staff/push', { method: 'POST', as: 'admin', body: { endpoint: `${pushBase}/admin`, keys, topics: ['reservations', 'reviews'] } });
  await call(`/api/public/table/${tables[5].token}/feedback`, { method: 'POST', body: { rating: 5, comment: 'Υπέροχο χταπόδι', guestId: 'g-1' } });
  await settle();
  const review = pushesTo('/admin').at(-1);
  assert.match(review.title, /★★★★★$/);
  assert.match(review.body, /^Υπέροχο χταπόδι/);
});

test('the owner stays signed in while using the admin app', async () => {
  const signup = await call('/api/account/signup', { method: 'POST', body: {
    business: 'Ουζερί Το Μπλε', email: 'owner@example.com', password: 'secret-pass-1', acceptTerms: true, plan: 'pro', tables: 4 } });
  assert.equal(signup.status, 201, JSON.stringify(signup.data));
  const cookie = signup.setCookie.match(/staff=[^;]+/)[0];
  // Fresh logins are not renewed on every request.
  assert.equal((await call('/api/staff/me', { cookie })).setCookie, null);
  // Two days later the login is renewed for another 30 days.
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 86400_000 });
  try {
    const me = await call('/api/staff/me', { cookie });
    assert.equal(me.status, 200);
    assert.match(me.setCookie || '', /staff=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000/);
    const [, , exp] = me.setCookie.match(/staff=([^;]+)/)[1].split('.');
    assert.ok(Number(exp) - Date.now() > 29.9 * 86400_000);
  } finally { mock.timers.reset(); }
  // A login made before logins carried the account's tag still works until it expires, but is not renewed.
  const { getVenue } = await import('../server/db.js');
  const [vid, role, , who] = cookie.slice('staff='.length).split('.');
  assert.match(who, /^\d+~[0-9a-f]{12}$/);
  const venue = await getVenue(Number(vid));
  const legacyValue = `${vid}.${role}.${Date.now() + 86400_000}.${who.split('~')[0]}`;
  const { createHmac } = await import('node:crypto');
  const legacy = `staff=${legacyValue}.${createHmac('sha256', venue.settings.secret).update(legacyValue).digest('base64url')}`;
  const old = await call('/api/staff/me', { cookie: legacy });
  assert.deepEqual([old.status, old.setCookie], [200, null]);
  // On a real venue the staff see the guest's phone and e-mail as given.
  await call('/api/admin/settings', { method: 'PUT', cookie, body: { reservations: { enabled: true, hours: [{ days: [], from: '12:00', to: '23:00' }], lead: 0 } } });
  const open = (await call(`/api/public/menu/${venue.slug}/booking`)).data;
  const made = await call(`/api/public/menu/${venue.slug}/booking`, { method: 'POST', body: {
    day: open.days.at(-1), time: '20:00', party: 2, name: 'Ελένη', phone: '6970000000', email: 'eleni@example.com' } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const kept = (await call(`/api/staff/reservations?from=${open.days.at(-1)}`, { cookie })).data.list[0];
  assert.deepEqual([kept.phone, kept.email], ['6970000000', 'eleni@example.com']);
});

// ---------------------------------------------------------------------------
// The super admin as an app
// ---------------------------------------------------------------------------
test('the super admin app stays signed in and is told about signups and requests', async () => {
  const { ensureSuperAdmin } = await import('../server/db.js');
  await ensureSuperAdmin('boss@example.com', 'super-secret-123');
  const login = await call('/api/super/login', { method: 'POST', body: { email: 'boss@example.com', password: 'super-secret-123' } });
  assert.match(login.setCookie, /Max-Age=2592000/);
  const boss = login.setCookie.split(';')[0];
  // Not renewed on every request; two days later, for another 30 days.
  assert.equal((await call('/api/super/me', { cookie: boss })).setCookie, null);
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 86400_000 });
  try {
    assert.match((await call('/api/super/me', { cookie: boss })).setCookie || '', /^super=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000/);
  } finally { mock.timers.reset(); }

  // This phone subscribes (a staff login cannot) and gets a first notification.
  const endpoint = `${pushBase}/super`;
  assert.equal((await call('/api/super/push', { method: 'POST', as: 'admin', body: { endpoint, keys } })).status, 401);
  const sub = await call('/api/super/push', { method: 'POST', cookie: boss, body: { endpoint, keys } });
  assert.deepEqual([sub.status, sub.data.sent], [201, 201]);
  assert.equal(pushesTo('/super')[0].url, '/super');
  assert.equal((await call(`/api/super/push?endpoint=${encodeURIComponent(endpoint)}`, { cookie: boss })).data.on, true);

  // An open super admin screen hears the news live; a staff login cannot listen.
  assert.equal((await fetch(`${base}/api/super/stream`, { headers: { Cookie: cookies.admin } })).status, 401);
  const live = new AbortController();
  const heard = [];
  const listening = fetch(`${base}/api/super/stream`, { headers: { Cookie: boss }, signal: live.signal }).then(async (res) => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body) heard.push(decoder.decode(chunk));
  }).catch(() => {});
  await settle();

  // A new venue signs up, then its owner sends a request.
  const signup = await call('/api/account/signup', { method: 'POST', body: {
    business: 'Καφέ Ήλιος', email: 'ilios@example.com', password: 'secret-pass-2', acceptTerms: true, plan: 'pro', tables: 3 } });
  assert.equal(signup.status, 201, JSON.stringify(signup.data));
  await settle();
  const joined = pushesTo('/super').at(-1);
  assert.equal(joined.title, 'Νέα εγγραφή · Καφέ Ήλιος');
  assert.match(joined.body, /ilios@example\.com$/);
  const owner = signup.setCookie.match(/staff=[^;]+/)[0];
  assert.equal((await call('/api/admin/requests', { method: 'POST', cookie: owner, body: { kind: 'help', message: 'Θέλουμε βοήθεια με τις φωτογραφίες' } })).status, 201);
  await settle();
  const asked = pushesTo('/super').at(-1);
  assert.equal(asked.title, 'Νέο αίτημα · Καφέ Ήλιος');
  assert.match(asked.body, /Θέλουμε βοήθεια με τις φωτογραφίες$/);
  assert.equal(asked.url, '/super?view=requests');
  const events = heard.join('').split('\n\n').filter((x) => x.startsWith('event: news')).map((x) => JSON.parse(x.split('\ndata: ')[1]));
  assert.deepEqual(events.map((x) => [x.title, x.url]), [['Νέα εγγραφή · Καφέ Ήλιος', '/super'], ['Νέο αίτημα · Καφέ Ήλιος', '/super?view=requests']]);
  live.abort();
  await listening;

  // Turned off on this phone; turned on again, a new password stops it.
  await call('/api/super/push/off', { method: 'POST', cookie: boss, body: { endpoint } });
  assert.equal((await call(`/api/super/push?endpoint=${encodeURIComponent(endpoint)}`, { cookie: boss })).data.on, false);
  await call('/api/super/push', { method: 'POST', cookie: boss, body: { endpoint, keys } });
  await ensureSuperAdmin('boss@example.com', 'another-secret-456');
  assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM admin_push_subscriptions')).n), 0);
  assert.equal((await call('/api/super/me', { cookie: boss })).status, 401);
});

test('old reservations are not kept after a venue is deleted', async () => {
  const { deleteVenue, venueBySlug } = await import('../server/db.js');
  const venue = await venueBySlug('demo');
  assert.ok((await db.get('SELECT COUNT(*) AS n FROM reservations WHERE venue_id = ?', [venue.id])).n > 0);
  await deleteVenue(venue.id);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM reservations WHERE venue_id = ?', [venue.id])).n), 0);
});
