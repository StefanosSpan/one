// Booking a table: the venue's booking page (/m/<venue>/book) and the guest's own booking (/b/<code>), followed live.
// Both wear the venue's menu look (colour, theme, logo, cover) and speak the guest's language by the menu's rules.
import { $, $$, esc, api, toast, sheet, stream } from './util.js';
import { LANGUAGES, STRINGS, pick } from './i18n.js';
import { applyTheme, applyBrand } from './theme.js';
import { icon } from './icons.js';

// /m/<venue>/book: the form. /b/<code>: one booking (the address the guest keeps, also in the e-mails).
const [kind, key] = location.pathname.split('/').filter(Boolean);
const S = {
  mode: kind === 'b' ? 'booking' : 'form',
  slug: kind === 'b' ? '' : key,
  code: kind === 'b' ? key : '',
  data: null, // the venue with its rules and open days (form), or the booking with its venue (booking)
  lang: 'el',
  party: 2,
  day: '',
  time: '',
  times: null, // [{time, open}] of the chosen day and party; null until the first answer
  timesFailed: false,
  draft: null, // what the guest typed, kept across a change of language
  mine: undefined, // the upcoming booking shown above the form (null: none)
  busy: false,
};
let follow = null; // live updates of the booking page
let seenStatus = ''; // the status the guest has been told about (an update can arrive twice: the stream and our own answer)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function read(k) { try { return localStorage.getItem(k); } catch { return null; } }
function write(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private mode */ } }
// The phone's own random id, shared with the menu (loyalty): one table a day per phone.
function guestId() {
  let id = read('guestId');
  if (!id) { id = crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; write('guestId', id); }
  return id;
}
function readList(k) { try { const v = JSON.parse(read(k) || '[]'); return Array.isArray(v) ? v.filter((x) => x && typeof x.code === 'string') : []; } catch { return []; } }

const t = (k) => STRINGS[S.lang]?.[k] ?? STRINGS.en[k] ?? k;
const tf = (k, vars) => t(k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');
const tr = (obj) => pick(obj, S.lang, S.data?.defaultLanguage);
// "1 άτομο", "4 άτομα"; Polish has three forms (osoba, osoby, osób).
const guests = (n) => {
  const k = `guests_${new Intl.PluralRules(S.lang).select(n)}`;
  return tf(STRINGS[S.lang]?.[k] ? k : 'guests_other', { n });
};

const venue = () => S.data.restaurant;
const us = () => venue()?.market === 'us';
const telHref = (phone) => `tel:${String(phone).replace(/[^\d+]/g, '')}`;
const mapsLink = (r) => r.mapsUrl || (r.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.address)}` : '');
const site = () => venue().site || location.origin.replace(/\/\/[^.]+\.(?=[^.]+\.[^.]+$)/, '//');
const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

// Dates are the venue's own days ('YYYY-MM-DD'), read at noon UTC and written in UTC, so the phone's time zone never
// moves them to another date. Months and week days in the guest's language; the United States write "Sat, Dec 14".
const LOCALES = { el: 'el-GR', en: 'en-GB', de: 'de-DE', fr: 'fr-FR', it: 'it-IT', es: 'es-ES', nl: 'nl-NL', pl: 'pl-PL' };
const locale = () => (us() && { en: 'en-US', es: 'es-US' }[S.lang]) || LOCALES[S.lang] || 'en-GB';
const noon = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)); };
const dateText = (day, opts) => new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', ...opts }).format(noon(day));
const nextDay = (day) => { const d = noon(day); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const shortDate = (day) => dateText(day, { weekday: 'short', day: 'numeric', month: 'short' });
const longDate = (day) => { const s = dateText(day, { weekday: 'long', day: 'numeric', month: 'long' }); return s.charAt(0).toLocaleUpperCase(locale()) + s.slice(1); };
const monthShort = (day) => dateText(day, { month: 'short' }).replace(/\.$/, '');
// Today and tomorrow by name (the venue's today), other days by their short week day.
function dayName(day) {
  if (day === S.data.today) return t('today');
  if (S.data.today && day === nextDay(S.data.today)) return t('tomorrow');
  return dateText(day, { weekday: 'short' }).replace(/\.$/, '');
}
// 'HH:MM' as people read it there: 20:30, or 8:30 PM in the United States.
function clock(time) {
  if (!us()) return time;
  const [h, m] = time.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const summary = (day, time, party) => [shortDate(day), clock(time), guests(party)].join(' · ');

// The server's error codes, in words for the guest.
const ERRORS = { booking_disabled: 'bookingOff', venue_inactive: 'bookingOff', too_many_requests: 'tooMany', bad_time: 'errBadTime', bad_day: 'errBadTime',
  bad_party: 'errBadParty', party_too_large: 'errPartyLarge', bad_contact: 'fillContact', bad_email: 'errBadEmail', time_unavailable: 'errTimeGone',
  time_full: 'errTimeFull', already_booked: 'errAlready', invalid_table: 'venueNotFound', not_found: 'bookingNotFound', cannot_cancel: 'errCannotCancel' };
const errorText = (e) => t(ERRORS[e?.code] || 'error');
// The same checks as the server, so most mistakes show before anything is sent.
const phoneOk = (v) => /^\+?[\d\s().-]{6,20}$/.test(v) && v.replace(/\D/g, '').length >= 6;
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

// The guest's bookings at this venue on this phone, so the form can lead back to an upcoming one.
const mineKey = () => `bookings:${S.slug}`;
function rememberBooking(code, day, time) {
  write(mineKey(), JSON.stringify([{ code, day, time }, ...readList(mineKey()).filter((x) => x.code !== code)].slice(0, 10)));
}
const forgetBooking = (code) => write(mineKey(), JSON.stringify(readList(mineKey()).filter((x) => x.code !== code)));

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
const load = () => api(S.mode === 'form'
  ? `/api/public/menu/${encodeURIComponent(S.slug)}/booking`
  : `/api/public/booking/${encodeURIComponent(S.code)}`);

async function boot() {
  try {
    S.data = await load();
  } catch (e) {
    S.lang = phoneLanguage(Object.keys(STRINGS)) || 'en';
    renderMissing(e);
    return;
  }
  S.slug = S.data.slug || S.slug;
  S.lang = chooseLanguage();
  const r = venue();
  applyTheme(r.theme);
  applyBrand(r.brandColor);
  setFavicon(r.logoUrl);
  bindTop();
  render();
  if (S.mode === 'booking') live();
  // Back from another app (the phone's calendar, a call): the booking may have changed meanwhile.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.mode === 'booking') refresh(); });
}

// The menu's rules: the guest's own choice, then the venue's start language, then the phone's. A booking opened from
// the e-mail on another phone keeps the language it was made in.
function chooseLanguage() {
  const available = S.data.languages?.length ? S.data.languages : ['el'];
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked && available.includes(asked)) return asked;
  const saved = read('lang');
  if (saved && available.includes(saved)) return saved;
  if (S.mode === 'booking' && available.includes(S.data.lang)) return S.data.lang;
  if (S.data.startLanguage && available.includes(S.data.startLanguage)) return S.data.startLanguage;
  return phoneLanguage(available) || (available.includes('en') ? 'en' : S.data.defaultLanguage || available[0]);
}
function phoneLanguage(available) {
  for (const l of navigator.languages || [navigator.language]) {
    const code = String(l).slice(0, 2).toLowerCase();
    if (available.includes(code)) return code;
  }
  return '';
}

function setFavicon(url) {
  if (!url) return;
  for (const rel of ['icon', 'apple-touch-icon']) {
    let link = document.querySelector(`link[rel="${rel}"]`);
    if (!link) { link = document.createElement('link'); link.rel = rel; document.head.append(link); }
    link.href = url;
  }
}

// Top bar: back to the menu, the venue's name once the header has scrolled away (as on the menu), the language.
function bindTop() {
  const r = venue();
  $('#backLink').href = `/m/${encodeURIComponent(S.slug)}`;
  $('#backLink').hidden = false;
  $('#logo').hidden = !r.logoUrl;
  $('#logo').innerHTML = r.logoUrl ? `<img src="${esc(r.logoUrl)}" alt="" onerror="this.parentElement.hidden = true">` : '';
  $('#rname').textContent = r.name || '';
  $('#langBtn').hidden = (S.data.languages || []).length < 2;
  $('#langBtn').onclick = openLanguages;
  const sync = () => $('.top').classList.toggle('scrolled', window.scrollY > (r.coverUrl ? 120 : 40));
  window.addEventListener('scroll', sync, { passive: true });
  sync();
}

function render() {
  document.documentElement.lang = S.lang;
  $('#backLink').innerHTML = `${icon('chevronLeft', 16)}<span>${esc(t('menu'))}</span>`;
  $('#backLink').setAttribute('aria-label', t('viewMenu'));
  $('#langBtn').innerHTML = `${icon('globe', 15)}${LANGUAGES[S.lang].short}`;
  $('#langBtn').setAttribute('aria-label', t('language'));
  if (S.mode === 'form') renderForm(); else renderBooking();
}

function openLanguages() {
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${esc(t('language'))}</h2><button class="icon-btn" data-close aria-label="${esc(t('close'))}">${icon('x', 18)}</button></div>
    <div class="langs">${S.data.languages.map((l) => `
      <button class="lang-opt ${l === S.lang ? 'active' : ''}" data-l="${l}" lang="${l}">${esc(LANGUAGES[l].name)}<span class="code">${LANGUAGES[l].short}</span></button>`).join('')}
    </div>`);
  $$('.lang-opt', el).forEach((b) => b.onclick = () => {
    keepDraft();
    S.lang = b.dataset.l;
    write('lang', S.lang);
    close();
    render();
  });
}

function venueHeader() {
  const r = venue();
  const hours = tr(r.hours);
  return `
    ${r.coverUrl ? `<div class="cover"><img src="${esc(r.coverUrl)}" alt="" onerror="this.remove()"></div>` : ''}
    <section class="venue ${r.coverUrl ? 'on-cover' : ''} ${r.logoUrl ? 'with-logo' : ''}">
      ${r.logoUrl ? `<img class="venue-logo" src="${esc(r.logoUrl)}" alt="" onerror="this.remove()">` : ''}
      <div class="venue-text">
        <h1>${esc(r.name)}</h1>
        ${hours ? `<div class="meta"><span>${icon('clock', 13)}${esc(hours)}</span></div>` : ''}
      </div>
    </section>`;
}

// The privacy notice for guests (their name and phone are kept for the booking) and who made the page.
const footer = () => `<footer class="notices"><p class="notice-links">
  <a href="${esc(site())}/privacy#guests" target="_blank" rel="noopener">${esc(t('privacy'))}</a> ·
  ${esc(t('menuBy'))} <a href="${esc(site())}/" target="_blank" rel="noopener">Kalimenu</a></p></footer>`;

function renderMissing(e) {
  document.documentElement.lang = S.lang;
  document.title = t(S.mode === 'form' ? 'bookTitle' : 'yourBooking');
  const k = { not_found: 'bookingNotFound', invalid_table: 'venueNotFound', venue_inactive: 'bookingOff' }[e.code] || 'error';
  $('#app').innerHTML = `<div class="book-missing"><span class="bk-icon">${icon('calendar', 28)}</span><p>${esc(t(k))}</p></div>`;
}

// When the venue does not take bookings online (or has no day open): a friendly word, its phone and its menu.
function closedCard(text) {
  const r = venue();
  return `<section class="bk-status s-closed">
    <span class="bk-icon">${icon('calendar', 28)}</span>
    <h2>${esc(text)}</h2>
    ${r.phone ? `<p>${esc(t('bookingOffCall'))}</p>` : ''}
    <div class="bk-actions">
      ${r.phone ? `<a class="btn block" href="${esc(telHref(r.phone))}">${icon('phone', 17)}${esc(r.phone)}</a>` : ''}
      <a class="btn secondary block" href="/m/${esc(S.slug)}">${icon('book', 17)}${esc(t('viewMenu'))}</a>
    </div>
  </section>`;
}

// ---------------------------------------------------------------------------
// The booking form: guests, day, time, details; one button at the bottom (beside the form on wide screens).
// ---------------------------------------------------------------------------
function renderForm() {
  const r = venue();
  const rules = S.data.rules;
  document.title = `${t('bookTitle')} · ${r.name || ''}`;
  if (!S.data.enabled || !rules || !S.data.days?.length) {
    document.body.classList.remove('with-bar', 'wide');
    $('#app').innerHTML = `<div class="book">${venueHeader()}
      <h2 class="page-title book-closed-title">${esc(t('bookTitle'))}</h2>
      ${closedCard(t(S.data.enabled && rules ? 'noDays' : 'bookingOff'))}${footer()}</div>`;
    return;
  }
  if (!S.data.days.includes(S.day)) { S.day = S.data.days[0]; S.time = ''; S.times = null; }
  S.party = Math.min(Math.max(S.party, 1), rules.maxParty);
  // Filled in from the last booking (or pick-up order) on this phone.
  const d = S.draft || { name: read('bookName') || read('pickupName') || '', phone: read('bookPhone') || read('pickupPhone') || '', email: read('bookEmail') || '', note: '' };
  S.draft = null;
  document.body.classList.add('with-bar', 'wide');
  $('#app').innerHTML = `<div class="book">
    ${venueHeader()}
    <div id="mine"></div>
    <div class="book-grid">
      <form class="book-form" id="form" novalidate>
        <div class="book-intro">
          <h2 class="page-title">${esc(t('bookTitle'))}</h2>
          <p>${esc(t(rules.auto ? 'bookLeadAuto' : 'bookLeadRequest'))}</p>
        </div>
        ${rules.note ? `<p class="book-venue-note">${icon('info', 17)}<span>${esc(rules.note)}</span></p>` : ''}

        <section class="book-step" aria-labelledby="partyTitle">
          <h3 class="step-title" id="partyTitle">${icon('users', 15)}${esc(t('partySize'))}</h3>
          <div class="party-card">
            <div class="grow"><b id="partyText" aria-live="polite"></b><small>${partyHint(rules.maxParty)}</small></div>
            <div class="stepper">
              <button type="button" id="less" aria-label="${esc(t('partyLess'))}">${icon('minus', 18)}</button>
              <button type="button" id="more" aria-label="${esc(t('partyMore'))}">${icon('plus', 18)}</button>
            </div>
          </div>
        </section>

        <section class="book-step" aria-labelledby="dayTitle">
          <h3 class="step-title" id="dayTitle">${icon('calendar', 15)}${esc(t('bookDay'))}</h3>
          <div class="days-wrap">
            <button type="button" class="days-arrow prev" aria-label="${esc(t('daysPrev'))}" hidden>${icon('chevronLeft', 18)}</button>
            <div class="days" id="days" role="group" aria-labelledby="dayTitle">${S.data.days.map(dayChip).join('')}</div>
            <button type="button" class="days-arrow next" aria-label="${esc(t('daysNext'))}" hidden>${icon('chevron', 18)}</button>
          </div>
        </section>

        <section class="book-step" id="timeStep" aria-labelledby="timeTitle">
          <h3 class="step-title" id="timeTitle">${icon('clock', 15)}${esc(t('bookTime'))}</h3>
          <div id="times"></div>
        </section>

        <section class="book-step" id="details" aria-labelledby="detailsTitle">
          <h3 class="step-title" id="detailsTitle">${icon('edit', 15)}${esc(t('yourDetails'))}</h3>
          <div class="fields">
            <label class="field"><span>${esc(t('yourName'))}</span>
              <input class="input" id="bn" name="name" autocomplete="name" maxlength="60" required value="${esc(d.name)}"></label>
            <label class="field"><span>${esc(t('yourPhone'))}</span>
              <input class="input" id="bp" name="phone" type="tel" autocomplete="tel" inputmode="tel" maxlength="30" required value="${esc(d.phone)}"></label>
            <label class="field wide-field"><span>${esc(t('emailLabel'))} <small>${esc(t('emailWhy'))}</small></span>
              <input class="input" id="be" name="email" type="email" autocomplete="email" inputmode="email" maxlength="120" value="${esc(d.email)}"></label>
            <label class="field wide-field"><span>${esc(t('bookNote'))} <small>${esc(t('optional'))}</small></span>
              <textarea class="input" id="bnote" name="note" rows="2" maxlength="300" placeholder="${esc(t('bookNotePh'))}">${esc(d.note)}</textarea></label>
          </div>
          <p class="book-privacy">${icon('lock', 14)}<span>${esc(t('bookPrivacy'))}
            <a href="${esc(site())}/privacy#guests" target="_blank" rel="noopener">${esc(t('privacy'))}</a></span></p>
        </section>
      </form>

      <aside class="book-bar" aria-label="${esc(t('yourBooking'))}">
        <div class="book-bar-inner">
          <p class="bar-title">${esc(t('yourBooking'))}</p>
          <p class="book-sum" id="sum"></p>
          <button class="btn block book-submit" type="submit" form="form" id="submit">${esc(t(rules.auto ? 'confirmBooking' : 'sendRequest'))}</button>
        </div>
      </aside>
    </div>
    ${footer()}
  </div>`;
  bindForm();
  drawParty();
  drawTimes();
  drawSummary();
  if (!S.times) loadTimes();
  showMine();
}

// Larger groups call the venue (a tap on the phone number).
function partyHint(max) {
  const phone = venue().phone;
  return phone ? `${esc(tf('partyLarger', { n: max }))} <a href="${esc(telHref(phone))}">${esc(t('tilePhoneSub'))}</a>` : esc(tf('partyMax', { n: max }));
}

const dayChip = (day) => {
  const named = day === S.data.today || (S.data.today && day === nextDay(S.data.today));
  return `<button type="button" class="day-chip" data-day="${day}" aria-pressed="${day === S.day}"
    aria-label="${esc(named ? `${dayName(day)}, ${longDate(day)}` : longDate(day))}">
    <span class="dw">${esc(dayName(day))}</span><b>${noon(day).getUTCDate()}</b><span class="dm">${esc(monthShort(day))}</span></button>`;
};

function bindForm() {
  const rules = S.data.rules;
  let wait;
  const setParty = (n) => {
    const next = Math.min(Math.max(n, 1), rules.maxParty);
    if (next === S.party) return;
    S.party = next;
    drawParty();
    drawSummary();
    clearTimeout(wait);
    wait = setTimeout(loadTimes, 250); // a few taps in a row ask for the times once
  };
  $('#less').onclick = () => setParty(S.party - 1);
  $('#more').onclick = () => setParty(S.party + 1);

  const days = $('#days');
  days.onclick = (e) => {
    const b = e.target.closest('[data-day]');
    if (!b || b.dataset.day === S.day) return;
    S.day = b.dataset.day;
    S.time = '';
    $$('.day-chip', days).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    centerChip(b, smooth());
    drawSummary();
    loadTimes();
  };
  // Arrows for a mouse (touch scrolls the row); each hides at its end.
  const arrows = () => {
    $('.days-arrow.prev').hidden = days.scrollLeft < 8;
    $('.days-arrow.next').hidden = days.scrollLeft + days.clientWidth > days.scrollWidth - 8;
  };
  days.addEventListener('scroll', arrows, { passive: true });
  $('.days-arrow.prev').onclick = () => days.scrollBy({ left: -days.clientWidth * 0.8, behavior: smooth() });
  $('.days-arrow.next').onclick = () => days.scrollBy({ left: days.clientWidth * 0.8, behavior: smooth() });
  centerChip($('.day-chip[aria-pressed="true"]', days), 'auto');
  requestAnimationFrame(arrows);

  $('#times').onclick = (e) => {
    if (e.target.closest('#retry')) { loadTimes(); return; }
    const b = e.target.closest('[data-time]');
    if (!b || b.disabled) return;
    S.time = b.dataset.time;
    $$('.time-btn[data-time]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    drawSummary();
    // Next come the guest's details, when they are not filled in already.
    if (!$('#bn').value.trim() || !$('#bp').value.trim()) $('#details').scrollIntoView({ behavior: smooth(), block: 'nearest' });
  };
  $('#form').onsubmit = submit;
  $$('#form .input').forEach((i) => i.addEventListener('input', () => i.removeAttribute('aria-invalid')));
}

// Scrolls only the row of days (never the page) so the chosen day sits in the middle.
function centerChip(chip, behavior) {
  const row = chip?.parentElement;
  if (row) row.scrollTo({ left: Math.max(0, chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2), behavior });
}

function drawParty() {
  $('#partyText').textContent = guests(S.party);
  $('#less').disabled = S.party <= 1;
  $('#more').disabled = S.party >= S.data.rules.maxParty;
}

let timesAsked = 0;
async function loadTimes() {
  const n = ++timesAsked;
  $('#times')?.classList.add('loading');
  try {
    const res = await api(`/api/public/menu/${encodeURIComponent(S.slug)}/booking/times?day=${S.day}&party=${S.party}`);
    if (n !== timesAsked) return; // a newer question is on its way
    S.times = res.times;
    S.timesFailed = false;
  } catch (e) {
    if (n !== timesAsked) return;
    if (e.code === 'booking_disabled' || e.code === 'venue_inactive') { reloadVenue(); return; }
    S.times = [];
    S.timesFailed = true;
  }
  // A chosen time that has gone meanwhile (full for this party, or too soon now) is chosen no more.
  if (S.time && !S.times.some((x) => x.time === S.time && x.open)) S.time = '';
  drawTimes();
  drawSummary();
}

// Times grouped by the part of the day when the day has more than one (lunch and dinner).
const PARTS = [['timesMorning', (m) => m < 720], ['timesAfternoon', (m) => m >= 720 && m < 1020], ['timesEvening', (m) => m >= 1020]];
function drawTimes() {
  const box = $('#times');
  if (!box) return;
  box.classList.remove('loading');
  if (!S.times) {
    box.setAttribute('aria-busy', 'true');
    box.innerHTML = `<div class="times">${'<span class="time-btn sk"></span>'.repeat(8)}</div>`;
    return;
  }
  box.removeAttribute('aria-busy');
  if (S.timesFailed) {
    box.innerHTML = `<button type="button" class="no-times" id="retry">${icon('refresh', 20)}<b>${esc(t('error'))}</b></button>`;
    return;
  }
  const phone = venue().phone;
  const none = S.times.some((x) => x.open) ? '' : `<div class="no-times" role="status">${icon('calendar', 22)}<b>${esc(t('noTimes'))}</b>
    <span>${esc(t('tryOtherDay'))}${phone ? ` · <a href="${esc(telHref(phone))}">${esc(t('tilePhoneSub'))}</a>` : ''}</span></div>`;
  const groups = PARTS.map(([k, fits]) => [k, S.times.filter((x) => fits(minutes(x.time)))]).filter(([, list]) => list.length);
  box.innerHTML = groups.map(([k, list]) => `<div class="times-group">${groups.length > 1 ? `<h4>${esc(t(k))}</h4>` : ''}
    <div class="times">${list.map(timeButton).join('')}</div></div>`).join('') + none;
}
const timeButton = (x) => (x.open
  ? `<button type="button" class="time-btn" data-time="${x.time}" aria-pressed="${x.time === S.time}">${esc(clock(x.time))}</button>`
  : `<button type="button" class="time-btn" disabled title="${esc(t('timeTaken'))}" aria-label="${esc(`${clock(x.time)}, ${t('timeTaken')}`)}">${esc(clock(x.time))}</button>`);

function drawSummary() {
  const sum = $('#sum');
  if (!sum) return;
  sum.innerHTML = `<span>${icon('calendar', 15)}${esc(shortDate(S.day))}</span>
    <span class="${S.time ? '' : 'missing'}">${icon('clock', 15)}${esc(S.time ? clock(S.time) : t('chooseTime'))}</span>
    <span>${icon('users', 15)}${esc(guests(S.party))}</span>`;
  $('#submit').classList.toggle('dim', !S.time);
}

// What the guest typed survives a change of language.
function keepDraft() {
  if (S.mode !== 'form' || !$('#bn')) return;
  S.draft = { name: $('#bn').value, phone: $('#bp').value, email: $('#be').value, note: $('#bnote').value };
}

// The venue stopped taking bookings while the page was open: show it as it is now.
async function reloadVenue() {
  try { keepDraft(); S.data = await load(); S.times = null; render(); } catch { /* keep the page as it is */ }
}

// A small card above the form leading to an upcoming booking made on this phone.
async function showMine() {
  if (S.mine === undefined) {
    S.mine = null;
    const list = readList(mineKey()).filter((x) => x.day >= S.data.today);
    write(mineKey(), list.length ? JSON.stringify(list) : ''); // bookings of past days are forgotten
    list.sort((a, b) => `${a.day} ${a.time}`.localeCompare(`${b.day} ${b.time}`));
    for (const x of list.slice(0, 3)) {
      try {
        const b = await api(`/api/public/booking/${encodeURIComponent(x.code)}`);
        if (['pending', 'confirmed'].includes(b.status)) { S.mine = { code: x.code, ...b }; break; }
      } catch (e) {
        if (e.status === 404) forgetBooking(x.code);
      }
    }
  }
  const box = $('#mine');
  const b = S.mine;
  if (!box || !b) return;
  box.innerHTML = `<a class="book-mine" href="/b/${encodeURIComponent(b.code)}">
    <span class="ti">${icon('calendar', 20)}</span>
    <span class="grow"><b>${esc(t('yourBooking'))}</b><small>${esc(summary(b.day, b.time, b.party))}</small>
      <span class="status s-${b.status}">${esc(t(b.status === 'confirmed' ? 'status_accepted' : 'status_pending'))}</span></span>
    ${icon('chevron', 18)}</a>`;
}

function flag(ids) {
  ids.forEach((id) => $(id).setAttribute('aria-invalid', 'true'));
  const first = $(ids[0]);
  first.scrollIntoView({ behavior: smooth(), block: 'center' });
  first.focus({ preventScroll: true });
}

async function submit(e) {
  e.preventDefault();
  if (S.busy) return;
  if (!S.time) {
    toast(t('chooseTime'), 'err');
    $('#timeStep').scrollIntoView({ behavior: smooth(), block: 'center' });
    return;
  }
  const value = (id) => $(id).value.trim();
  const [name, phone, email, note] = ['#bn', '#bp', '#be', '#bnote'].map(value);
  const wrong = [name.length < 2 && '#bn', !phoneOk(phone) && '#bp', email && !emailOk(email) && '#be'].filter(Boolean);
  if (wrong.length) {
    toast(t(wrong[0] === '#be' ? 'errBadEmail' : 'fillContact'), 'err');
    flag(wrong);
    return;
  }
  S.busy = true;
  const btn = $('#submit');
  btn.disabled = true;
  let res;
  try {
    res = await api(`/api/public/menu/${encodeURIComponent(S.slug)}/booking`, { method: 'POST',
      body: { day: S.day, time: S.time, party: S.party, name, phone, email, note, lang: S.lang, guestId: guestId() } });
  } catch (err) {
    S.busy = false;
    btn.disabled = false;
    toast(errorText(err), 'err');
    if (err.code === 'bad_contact') flag(name.length < 2 ? ['#bn'] : ['#bp']);
    else if (err.code === 'bad_email') flag(['#be']);
    else if (['time_full', 'time_unavailable', 'bad_time'].includes(err.code)) {
      S.time = '';
      drawSummary();
      loadTimes();
      $('#timeStep').scrollIntoView({ behavior: smooth(), block: 'center' });
    } else if (err.code === 'booking_disabled') reloadVenue();
    return;
  }
  // Filled in for next time, on this phone only.
  write('bookName', name);
  write('bookPhone', phone);
  write('bookEmail', email);
  rememberBooking(res.code, S.day, S.time);
  toast(t(res.status === 'confirmed' ? 'bookingMade' : 'bookingSent'), 'ok');
  // From now on the page is the booking's own address, so a refresh or a bookmark keeps it.
  history.replaceState(null, '', res.url);
  S.mode = 'booking';
  S.code = res.code;
  S.busy = false;
  try {
    S.data = await load();
  } catch {
    location.replace(res.url);
    return;
  }
  window.scrollTo({ top: 0 });
  render();
  live();
}

// ---------------------------------------------------------------------------
// The guest's booking: its status (live), the details, the venue's reply, calendar, cancel, the venue's contact.
// ---------------------------------------------------------------------------
const STATUS_ICON = { pending: 'clock', confirmed: 'check', declined: 'x', cancelled: 'ban', arrived: 'utensils', no_show: 'alert' };
const ENDED = ['declined', 'cancelled', 'no_show'];

function renderBooking() {
  const b = S.data;
  const r = venue();
  const st = STATUS_ICON[b.status] ? b.status : 'pending';
  document.title = `${t('yourBooking')} · ${r.name || ''}`;
  document.body.classList.remove('with-bar', 'wide');
  seenStatus ||= st;
  rememberBooking(S.code, b.day, b.time);
  const again = ENDED.includes(st) && b.bookingOpen;
  const change = r.phone && ['pending', 'confirmed'].includes(st);
  $('#app').innerHTML = `<div class="book booking">
    ${venueHeader()}
    <section class="bk-status s-${st}" aria-live="polite">
      <span class="bk-icon">${icon(STATUS_ICON[st], 30)}</span>
      <h2>${esc(t(`bk_${st}`))}</h2>
      <p>${esc(t(`bk_${st}_sub`))}</p>
      ${st === 'pending' ? `<span class="bk-live"><i></i>${esc(t('liveUpdates'))}</span>` : ''}
    </section>

    <article class="bk-ticket ${ENDED.includes(st) ? 'ended' : ''}" aria-label="${esc(t('yourBooking'))}">
      <div class="bk-when">
        <span class="cal" aria-hidden="true"><span>${esc(monthShort(b.day))}</span><b>${noon(b.day).getUTCDate()}</b></span>
        <div class="grow"><b>${esc(longDate(b.day))}</b><span class="bk-time">${esc(clock(b.time))}</span></div>
      </div>
      <dl class="bk-rows">
        <div><dt>${icon('users', 16)}${esc(t('partySize'))}</dt><dd>${esc(guests(b.party))}</dd></div>
        <div><dt>${icon('edit', 16)}${esc(t('yourName'))}</dt><dd>${esc(b.name)}</dd></div>
        ${b.note ? `<div class="stack"><dt>${icon('message', 16)}${esc(t('bookNote'))}</dt><dd>${esc(b.note)}</dd></div>` : ''}
      </dl>
    </article>

    ${b.reply ? `<section class="bk-reply"><h3>${icon('message', 15)}${esc(t('venueMessage'))}</h3><p>${esc(b.reply)}</p></section>` : ''}

    ${b.canCancel || again ? `<div class="bk-actions">
      ${b.canCancel ? `<button type="button" class="btn secondary block" id="ics">${icon('calendar', 17)}${esc(t('addToCalendar'))}</button>
        <button type="button" class="btn danger block" id="cancel">${icon('x', 17)}${esc(t('cancelBooking'))}</button>` : ''}
      ${again ? `<a class="btn block" href="/m/${esc(S.slug)}/book">${icon('calendar', 17)}${esc(t('newBooking'))}</a>` : ''}
    </div>` : ''}
    ${change ? `<p class="bk-change">${esc(t('needChange'))} <a href="${esc(telHref(r.phone))}">${esc(t('tilePhoneSub'))}</a></p>` : ''}

    ${contactCard()}

    <nav class="bk-links ${b.bookingOpen && !again ? '' : 'one'}">
      <a class="btn secondary" href="/m/${esc(S.slug)}">${icon('book', 17)}${esc(t('viewMenu'))}</a>
      ${b.bookingOpen && !again ? `<a class="btn secondary" href="/m/${esc(S.slug)}/book">${icon('plus', 17)}${esc(t('newBooking'))}</a>` : ''}
    </nav>
    ${footer()}
  </div>`;
  $('#ics')?.addEventListener('click', downloadIcs);
  $('#cancel')?.addEventListener('click', cancelBooking);
}

function contactCard() {
  const r = venue();
  const maps = mapsLink(r);
  if (!r.phone && !r.address) return '';
  const row = (ic, title, body) => `<div class="info-row">${icon(ic, 20)}<div><h3>${esc(title)}</h3>${body}</div></div>`;
  return `<section class="bk-contact" aria-labelledby="contactTitle">
    <h3 class="step-title" id="contactTitle">${esc(t('contact'))}</h3>
    ${r.phone ? row('phone', t('phone'), `<p><a href="${esc(telHref(r.phone))}">${esc(r.phone)}</a></p>`) : ''}
    ${r.address ? row('pin', t('address'), `<p>${esc(r.address)}</p>${maps ? `<a href="${esc(maps)}" target="_blank" rel="noopener">${esc(t('openMaps'))}</a>` : ''}`) : ''}
  </section>`;
}

// Live: the venue confirms or declines while the guest is looking (EventSource reconnects on its own).
function live() {
  follow?.close();
  let lost = false;
  let wait;
  follow = stream(`/api/public/booking/${encodeURIComponent(S.code)}/stream`, { 'booking:update': refresh }, (online) => {
    const bar = $('#offline');
    clearTimeout(wait);
    // A short drop (or leaving the page) is not worth a banner; a longer one is.
    if (online) bar.hidden = true;
    else wait = setTimeout(() => { bar.textContent = t('offline'); bar.hidden = false; }, 2500);
    if (online && lost) refresh(); // whatever changed while the line was down
    lost = !online;
  });
}

async function refresh() {
  if (S.mode !== 'booking') return;
  try { S.data = await load(); } catch { return; }
  render();
  const now = S.data.status;
  if (now !== seenStatus) {
    seenStatus = now;
    toast(t(`bk_${now}`), ['confirmed', 'arrived'].includes(now) ? 'ok' : '');
    if (now === 'confirmed') navigator.vibrate?.(120);
  }
}

async function cancelBooking(e) {
  const btn = e.currentTarget;
  if (!confirm(t('cancelConfirm'))) return;
  btn.disabled = true;
  try {
    await api(`/api/public/booking/${encodeURIComponent(S.code)}/cancel`, { method: 'POST' });
  } catch (err) {
    toast(errorText(err), 'err');
    btn.disabled = false;
  }
  refresh();
}

// An .ics file made here for the phone's calendar, two hours long: the moment in UTC (so a calendar in another time
// zone shows it right), or the venue's local time as written when the server did not send the moment.
function downloadIcs() {
  const b = S.data;
  const r = venue();
  const [y, mo, d] = b.day.split('-').map(Number);
  const at = Date.parse(b.at || '');
  const utc = Number.isFinite(at);
  const start = utc ? at : Date.UTC(y, mo - 1, d, ...b.time.split(':').map(Number));
  const stamp = (ms, utc = false) => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15) + (utc ? 'Z' : '');
  const text = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
  const link = `${location.origin}/b/${S.code}`;
  const about = [`${t('yourBooking')}: ${b.name}, ${guests(b.party)}`, r.phone && `${t('phone')}: ${r.phone}`, link].filter(Boolean).join('\n');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Kalimenu//Booking//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${S.code}@kalimenu`, `DTSTAMP:${stamp(Date.now(), true)}`, `DTSTART:${stamp(start, utc)}`, `DTEND:${stamp(start + 2 * 3600_000, utc)}`,
    `SUMMARY:${text(`${r.name} · ${guests(b.party)}`)}`, r.address && `LOCATION:${text(r.address)}`, `DESCRIPTION:${text(about)}`, `URL:${link}`,
    'END:VEVENT', 'END:VCALENDAR'].filter(Boolean);
  const file = new Blob([`${lines.map(fold).join('\r\n')}\r\n`], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = `${S.slug || 'booking'}-${b.day}.ics`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
// Lines of an .ics file hold at most 75 bytes; a longer one goes on after a line break and a space.
function fold(line) {
  const enc = new TextEncoder();
  let out = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > 74) { out += '\r\n '; bytes = 1; }
    out += ch;
    bytes += n;
  }
  return out;
}

boot();
