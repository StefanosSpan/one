import { $, $$, esc, api, toast, sheet, euro, L10N, hm, beep, timeAgo } from './util.js';
import { icon } from './icons.js';
import { requireLogin, topBar, liveStaff, itemName, optionNames, KIND, spotName } from './staff.js';
import { LANGUAGES, STRINGS } from './i18n.js';
import { applyTheme, applyBrand, THEME_PRESETS } from './theme.js';
import { pushState, enablePush, renewPush, disablePush, pushTopics, setPushTopics, PUSH_TOPICS } from './push.js';
import { en } from './lang.js';

let settings = null;
let bar = null; // the top bar: its sound switch decides whether new bookings beep
let pendingCount = 0; // reservation requests waiting for an answer (today on)
const TAB_KEYS = ['dash', 'reservations', 'history', 'receipts', 'menu', 'tables', 'look', 'store', 'settings', 'billing', 'help'];
let tab = TAB_KEYS.includes(new URLSearchParams(location.search).get('tab')) ? new URLSearchParams(location.search).get('tab') : 'dash';

// The browser offers to install the admin app (Chrome and Edge on Android and computers). Kept for the button in
// Settings; listened to before the login check, because the offer can come while the page is still loading.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; drawInstallCard(); });
window.addEventListener('appinstalled', () => { installPrompt = null; drawInstallCard(); });

const me = await requireLogin(['admin']);
if (me) start();

const TAG_LABELS = { popular: 'Δημοφιλές', new: 'Νέο', vegetarian: 'Χορτοφαγικό', vegan: 'Vegan', gluten_free: 'Χωρίς γλουτένη', spicy: 'Πικάντικο',
  frozen: 'Κατεψυγμένο', suggest: 'Προτείνεται στο καλάθι' };
const DAY_SHORT = ['Δε', 'Τρ', 'Τε', 'Πε', 'Πα', 'Σα', 'Κυ'];

// Days + hours editor, e.g. breakfast Mon–Sun 07:00–11:00 or happy hour 18:00–20:00.
// `hint: false` leaves out the hint below (reservation hours have their own rules).
function windowEditor(id, win, { hint = true } = {}) {
  const w = win || { days: [], from: '', to: '' };
  return `<div class="win" id="${id}">
    <div class="days">${DAY_SHORT.map((d, i) => `<label><input type="checkbox" value="${i + 1}" ${(w.days || []).includes(i + 1) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div>
    <div class="times"><label>από <input class="input" type="time" data-w="from" value="${esc(w.from || '')}"></label>
      <label>έως <input class="input" type="time" data-w="to" value="${esc(w.to || '')}"></label></div>
    ${hint ? '<p class="muted small">Χωρίς ημέρες = κάθε μέρα. Χωρίς ώρες = όλη μέρα. Μπορεί να περνά τα μεσάνυχτα (π.χ. 22:00–02:00).</p>' : ''}
  </div>`;
}
const readWindow = (root) => ({
  days: $$('.days input:checked', root).map((c) => Number(c.value)),
  from: $('[data-w=from]', root).value, to: $('[data-w=to]', root).value,
});
const describeWindow = (w) => {
  if (!w) return '';
  const days = (w.days || []).length && w.days.length < 7 ? w.days.map((d) => DAY_SHORT[d - 1]).join(' ') : 'Κάθε μέρα';
  return `${days}${w.from && w.to ? ` ${w.from}–${w.to}` : ''}`;
};


function start() {
  bar = topBar(me, 'admin', 'Διαχείριση');
  if (me.owner) venueSwitcher();
  const tabs = [['dash', 'Επισκόπηση'], ['reservations', 'Κρατήσεις'], ['history', 'Ιστορικό παραγγελιών'], ['receipts', 'Αποδείξεις'], ['menu', 'Μενού'], ['tables', 'Θέσεις & QR'], ['look', 'Εμφάνιση'], ['store', 'Κατάστημα'], ['settings', 'Ρυθμίσεις'], ['billing', 'Συνδρομή'], ['help', 'Βοήθεια']];
  // The reservations tab counts the requests waiting for an answer.
  $('#tabs').innerHTML = tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${l}${k === 'reservations' ? '<span class="tab-n" hidden></span>' : ''}</button>`).join('');
  $$('#tabs button').forEach((b) => b.onclick = () => go(b.dataset.tab));
  $('#tabs .active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  liveStaff((evt, data) => {
    if (evt.startsWith('reservation') || evt === 'reconnect') reservationEvent(evt, data);
    if ((tab === 'dash' || tab === 'history') && evt.startsWith('order')) render();
  });
  render();
  refreshPending();
  // This phone keeps its notifications for the owner signed in now (ignored where there are none).
  renewPush().catch(() => {});
}

// Owners with several venues switch between them from the top bar.
async function venueSwitcher() {
  let venues = [];
  try { ({ venues } = await api('/api/account/venues')); } catch { return; }
  if (venues.length < 2) return;
  const sel = document.createElement('select');
  sel.className = 'input station-select';
  sel.innerHTML = venues.map((v) => `<option value="${v.id}" ${v.current ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
  sel.onchange = async () => { location.href = (await api(`/api/account/venues/${sel.value}/switch`, { method: 'POST' })).next; };
  document.querySelector('#soundBtn')?.before(sel);
}

function go(next) {
  tab = next;
  $$('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  $('#tabs .active')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  history.replaceState(null, '', tab === 'dash' ? location.pathname : `?tab=${tab}`);
  render();
}

async function render() {
  settings = await api('/api/admin/settings');
  const views = { dash: renderDash, reservations: renderReservations, history: renderHistory, receipts: renderReceipts, menu: renderMenu, tables: renderTables, look: renderLook, store: renderStore, settings: renderSettings, billing: renderBilling, help: renderHelp };
  await views[tab]();
  $$('[data-go]').forEach((b) => b.onclick = (e) => { e.preventDefault(); go(b.dataset.go); });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// Currency sign in labels: euros, or dollars for venues in the United States.
const CUR = () => (L10N.currency === 'USD' ? '$' : '€');

function i18nEditor(defs, values = {}) {
  // The venue's own language first (English in the United States).
  const langs = [settings.defaultLanguage, ...settings.languages].filter((l, i, all) => settings.languages.includes(l) && all.indexOf(l) === i);
  return `<div class="i18n">
    <div class="lang-tabs">${langs.map((l, i) => `<button type="button" data-lang="${l}" class="${i === 0 ? 'active' : ''}">${LANGUAGES[l].short}</button>`).join('')}</div>
    ${langs.map((l, i) => `<div data-pane="${l}" ${i ? 'hidden' : ''}>
      ${defs.map((d) => `<label class="field"><span>${esc(d.label)} · ${LANGUAGES[l].name}</span>
        ${d.textarea
          ? `<textarea class="input" rows="2" maxlength="${d.max || 400}" data-f="${d.key}" data-l="${l}">${esc(values[d.key]?.[l] || '')}</textarea>`
          : `<input class="input" maxlength="${d.max || 100}" data-f="${d.key}" data-l="${l}" value="${esc(values[d.key]?.[l] || '')}">`}
      </label>`).join('')}
    </div>`).join('')}
    <p class="muted small">Όσες γλώσσες μείνουν κενές εμφανίζονται στα Αγγλικά ή στα Ελληνικά. Η κόκκινη ένδειξη σημαίνει ότι λείπει μετάφραση.</p>
  </div>`;
}

function bindI18n(root) {
  const box = $('.i18n', root);
  const mark = () => $$('[data-lang]', box).forEach((b) => {
    const first = $$(`[data-l="${b.dataset.lang}"]`, box)[0];
    b.classList.toggle('missing', !!first && !first.value.trim());
  });
  $$('[data-lang]', box).forEach((b) => b.onclick = () => {
    $$('[data-lang]', box).forEach((x) => x.classList.toggle('active', x === b));
    $$('[data-pane]', box).forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.lang; });
  });
  box.addEventListener('input', mark);
  mark();
  return () => {
    const out = {};
    for (const inp of $$('[data-f]', box)) {
      out[inp.dataset.f] ||= {};
      if (inp.value.trim()) out[inp.dataset.f][inp.dataset.l] = inp.value.trim();
    }
    return out;
  };
}

const readImage = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

async function uploadImage(file) {
  if (file.size > 4 * 1024 * 1024) throw new Error('Η εικόνα ξεπερνά τα 4MB');
  const { url } = await api('/api/admin/upload', { method: 'POST', body: { dataUrl: await readImage(file) } });
  return url;
}

// Photo picker with preview. Returns a getter for the current URL.
function photoField(root, sel, initial, { wide = false, contain = false, onChange } = {}) {
  let url = initial || '';
  const box = $(sel, root);
  const draw = () => {
    onChange?.(url);
    box.innerHTML = `<div class="photo-drop ${wide ? 'wide' : ''} ${contain ? 'contain' : ''} ${url ? 'has' : ''}">
      ${url ? `<img src="${esc(url)}" alt="" onerror="this.style.opacity=0">` : `<div class="ph">${icon('image', 26)}<span>Ανέβασμα φωτογραφίας</span><small>JPG, PNG, WEBP · έως 4MB</small></div>`}
      <input type="file" accept="image/*">
    </div>
    ${url ? `<button type="button" class="btn ghost sm rm">${icon('trash', 14)} Αφαίρεση φωτογραφίας</button>` : ''}`;
    $('input', box).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try { url = await uploadImage(f); draw(); } catch (err) { toast(err.message, 'err'); }
    };
    $('.rm', box)?.addEventListener('click', () => { url = ''; draw(); });
  };
  draw();
  return () => url;
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
let statDays = 1;
async function renderDash() {
  const [s, spots, menu, fb, ds, tip] = await Promise.all([api(`/api/admin/stats?days=${statDays}`), api('/api/admin/tables'), api('/api/admin/menu'),
    api('/api/admin/feedback'), api('/api/admin/dish-stats?days=30'), appTip()]);
  const max = Math.max(1, ...s.byDay.map((d) => d.revenue));
  $('#app').innerHTML = `
    ${planBanner()}
    ${tip}
    ${setupChecklist(spots, menu, s)}
    <div class="seg">
      ${[[1, 'Σήμερα'], [7, '7 ημέρες'], [30, '30 ημέρες']].map(([d, l]) => `<button class="${statDays === d ? 'active' : ''}" data-days="${d}">${l}</button>`).join('')}
    </div>
    <div class="stats">
      <div class="stat"><div class="l">Τζίρος παραγγελιών QR</div><div class="v">${euro(s.revenue)}</div></div>
      <div class="stat"><div class="l">Παραγγελίες</div><div class="v">${s.orders}</div></div>
      <div class="stat"><div class="l">Μέση παραγγελία</div><div class="v">${euro(s.avg)}</div></div>
      <div class="stat"><div class="l">Απορρίφθηκαν</div><div class="v">${s.rejected}</div></div>
    </div>
    <div class="grid">
      <div class="panel"><h3>Δημοφιλέστερα πιάτα</h3>
        ${s.top.length ? s.top.map((t, i) => `<div class="oline"><span><span class="rank">${i + 1}</span>${esc(itemName(t.name))}</span><span><b>${t.qty}</b> · ${euro(t.revenue)}</span></div>`).join('') : '<p class="muted">Δεν υπάρχουν ακόμη παραγγελίες.</p>'}
      </div>
      <div class="panel"><h3>Γλώσσες πελατών</h3>
        ${s.langs.length ? s.langs.map((l) => `<div class="oline"><span><span class="rank">${LANGUAGES[l.lang]?.short || l.lang}</span>${esc(LANGUAGES[l.lang]?.name || l.lang)}</span><b>${l.n}</b></div>`).join('') : '<p class="muted">—</p>'}
      </div>
      ${statDays > 1 ? `<div class="panel"><h3>Τζίρος ανά ημέρα</h3>
        <div class="bars" style="margin-bottom:1.5rem">${s.byDay.map((d) => `<div style="height:${Math.round((d.revenue / max) * 100)}%" title="${d.day}: ${euro(d.revenue)}"><span>${d.day.slice(8)}/${d.day.slice(5, 7)}</span></div>`).join('')}</div>
      </div>` : ''}
      <div class="panel"><h3>Αξιολογήσεις πελατών ${fb.average ? `<span class="muted small">· ${fb.average}/5 από ${fb.count}</span>` : ''}</h3>
        ${fb.list.length ? fb.list.slice(0, 6).map((f) => `<div class="fb-row"><span class="st">${'★'.repeat(f.rating)}${'☆'.repeat(5 - f.rating)}</span>
          <span class="muted small"> · ${esc(f.table)} · ${new Date(f.createdAt).toLocaleDateString(L10N.locale)}</span>${f.comment ? `<div>${esc(f.comment)}</div>` : ''}</div>`).join('')
          : '<p class="muted">Δεν υπάρχουν ακόμη αξιολογήσεις.</p>'}
      </div>
      <div class="panel"><h3>Προβολές και παραγγελίες ανά πιάτο <span class="muted small">· 30 ημέρες</span></h3>
        ${ds.items.length ? `<table class="data"><thead><tr><th>Πιάτο</th><th class="num">Προβολές</th><th class="num">Μερίδες</th></tr></thead><tbody>
          ${ds.items.slice(0, 10).map((i) => `<tr><td>${esc(itemName(i.name))}</td><td class="num">${i.views}</td><td class="num">${i.ordered}</td></tr>`).join('')}</tbody></table>
          <p class="muted small">Πολλές προβολές με λίγες μερίδες: ελέγξτε τιμή, φωτογραφία ή περιγραφή.</p>` : '<p class="muted">Δεν υπάρχουν ακόμη δεδομένα.</p>'}
      </div>
      <div class="panel"><h3>Γρήγορη δοκιμή</h3>
        <p class="muted small">Ανοίξτε το μενού μιας θέσης σε άλλη καρτέλα ή στο κινητό σας και κάντε μια δοκιμαστική παραγγελία.</p>
        <div class="links">
          ${spots.filter((t) => t.active).slice(0, 3).map((t) => `<a class="btn secondary sm" href="${esc(t.url)}" target="_blank">Μενού · ${esc((KIND[t.kind] || KIND.table).one)} ${esc(t.label)}</a>`).join('')}
          <a class="btn secondary sm" href="/staff/waiter" target="_blank">Σερβιτόρος</a>
          <a class="btn secondary sm" href="/staff/kitchen" target="_blank">Κουζίνα</a>
        </div>
      </div>
    </div>`;
  $$('[data-days]').forEach((b) => b.onclick = () => { statDays = Number(b.dataset.days); render(); });
  $('#hideSetup')?.addEventListener('click', () => {
    try { localStorage.setItem(`setupDone:${settings.venue.slug}`, '1'); } catch { /* private mode */ }
    $('#setup').remove();
  });
  $('#hideAppTip')?.addEventListener('click', () => {
    try { localStorage.setItem('appTip', 'hidden'); } catch { /* private mode */ }
    $('#appTip').remove();
  });
}

// ---------------------------------------------------------------------------
// Reservations: the bookings of a day, the week or the requests waiting for an answer, bookings taken by phone,
// and the venue's booking rules. Guests book from the menu's start screen or the booking link (see reservations.js).
// ---------------------------------------------------------------------------
const RES_DEFAULTS = { enabled: false, auto: false, hours: [{ days: [], from: '13:00', to: '22:30' }], slot: 30, maxParty: 8, capacity: 0,
  lead: 60, ahead: 30, closed: [], note: '' };
const RES_STATUS = { pending: ['Αναμονή επιβεβαίωσης', 'amber'], confirmed: ['Επιβεβαιωμένη', 'green'], declined: ['Απορρίφθηκε', 'gray'],
  cancelled: ['Ακυρώθηκε', 'gray'], arrived: ['Ήρθαν', ''], no_show: ['Δεν ήρθαν', 'red'] };
const RES_DONE = { confirmed: 'Η κράτηση επιβεβαιώθηκε', arrived: 'Σημειώθηκε ότι ήρθαν', no_show: 'Σημειώθηκε ότι δεν ήρθαν',
  cancelled: 'Η κράτηση ακυρώθηκε', declined: 'Η κράτηση απορρίφθηκε' };
const RES_VIEWS = [['today', 'Σήμερα'], ['tomorrow', 'Αύριο'], ['week', '7 ημέρες'], ['requests', 'Αιτήματα']];
const LEAD_OPTIONS = [[0, 'Χωρίς'], [30, '30′'], [60, '1 ώρα'], [120, '2 ώρες'], [240, '4 ώρες'], [1440, '1 ημέρα']];
const isLive = (r) => !['declined', 'cancelled'].includes(r.status);
const people = (n) => `${n} ${n === 1 ? 'άτομο' : 'άτομα'}`;

// What the tab shows (kept while the owner moves between tabs) and the last list drawn.
const rv = { view: 'today', day: '', setOpen: false };
let rvList = [];
let rvSeq = 0;
let rvSpots = null;

// Days and times of bookings are the venue's own ('YYYY-MM-DD', 'HH:MM'), whatever the time zone of this device:
// they are never read with new Date('YYYY-MM-DD') (UTC, a day early in the Americas).
function venueToday() {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: settings?.timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  } catch { return isoDay(new Date()); }
}
const addDay = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const dayName = (day, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString(L10N.locale, { timeZone: 'UTC', ...opts });
// '20:30' in Greece, '8:30 PM' in the United States.
const timeText = (t) => (L10N.market === 'us' ? new Date(`2000-01-01T${t}:00`).toLocaleTimeString(L10N.locale, { ...hm(), hour: 'numeric' }) : t);
const timeHtml = (t) => {
  const [, n, ap] = timeText(t).match(/^(\S+)\s*(.*)$/) || [0, t, ''];
  return `${esc(n)}${ap ? `<small>${esc(ap)}</small>` : ''}`;
};

function rvRange() {
  const today = venueToday();
  if (rv.view === 'tomorrow') return [addDay(today, 1), addDay(today, 1)];
  if (rv.view === 'week') return [today, addDay(today, 6)];
  // Requests: the staff list reaches about three months ahead at a time.
  if (rv.view === 'requests') return [today, addDay(today, 92)];
  if (rv.view === 'day' && rv.day) return [rv.day, rv.day];
  return [today, today];
}

// The red counter on the tab, the one on "Requests" and the number on the app's icon (installed app).
function setPending(n) {
  pendingCount = n;
  const tabN = $('#tabs [data-tab="reservations"] .tab-n');
  if (tabN) { tabN.textContent = n; tabN.hidden = !n; }
  const segN = $('#rvReqN');
  if (segN) { segN.textContent = n; segN.hidden = !n; }
  if (isStandalone()) {
    try { (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch?.(() => {}); } catch { /* not supported */ }
  }
}
async function refreshPending() {
  try {
    const d = await api('/api/staff/reservations');
    setPending(d.enabled ? d.pending : 0);
  } catch { /* shown again with the next change */ }
}

// A booking came in or changed (on this screen, the waiter's, or the guest's page): the list or the counter follows.
function reservationEvent(evt, data = {}) {
  if (evt === 'reservation:new' && data.source === 'guest') {
    if (data.status === 'pending' && bar?.soundEnabled()) beep(3);
    toast('Νέα κράτηση', 'ok');
  }
  if (tab === 'reservations' && $('#rvBody')) drawReservations();
  else refreshPending();
}

async function renderReservations() {
  const rs = { ...RES_DEFAULTS, ...(settings.reservations || {}) };
  if (!rs.enabled) {
    $('#app').innerHTML = `<div class="ar-wrap">${planBanner()}${reservationIntro()}${reservationSettingsPanel(rs, true)}</div>`;
    bindReservationSettings(rs);
    setPending(0);
    return;
  }
  $('#app').innerHTML = `<div class="ar-wrap">
    ${planBanner()}
    <div class="ar-bar">
      <div class="seg" role="group" aria-label="Κρατήσεις">${RES_VIEWS.map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${rv.view === k}"
        class="${rv.view === k ? 'active' : ''}">${l}${k === 'requests' ? `<span class="seg-n" id="rvReqN" ${pendingCount ? '' : 'hidden'}>${pendingCount}</span>` : ''}</button>`).join('')}</div>
      <div class="ar-daynav">
        <button type="button" class="mini" data-dstep="-1" title="Προηγούμενη ημέρα" aria-label="Προηγούμενη ημέρα">${icon('chevronLeft', 16)}</button>
        <input class="input" type="date" id="rvDay" value="${rvRange()[0]}" aria-label="Ημέρα">
        <button type="button" class="mini" data-dstep="1" title="Επόμενη ημέρα" aria-label="Επόμενη ημέρα">${icon('chevron', 16)}</button>
      </div>
      <button type="button" class="btn ar-new" id="rvNew">${icon('plus', 17)} Νέα κράτηση</button>
    </div>
    <div id="rvBody"><div class="spinner"></div></div>
    ${reservationSettingsPanel(rs, rv.setOpen)}
  </div>`;
  const syncBar = () => {
    $$('[data-view]').forEach((b) => { b.classList.toggle('active', b.dataset.view === rv.view); b.setAttribute('aria-pressed', b.dataset.view === rv.view); });
    $('#rvDay').value = rvRange()[0];
  };
  const pickDay = (d) => {
    const today = venueToday();
    rv.view = d === today ? 'today' : d === addDay(today, 1) ? 'tomorrow' : 'day';
    rv.day = d;
    syncBar(); drawReservations();
  };
  $$('[data-view]').forEach((b) => b.onclick = () => { rv.view = b.dataset.view; syncBar(); drawReservations(); });
  $('#rvDay').onchange = (e) => { if (e.target.value) pickDay(e.target.value); };
  $$('[data-dstep]').forEach((b) => b.onclick = () => pickDay(addDay(rvRange()[0], Number(b.dataset.dstep))));
  $('#rvNew').onclick = () => reservationSheet();
  $('#rsPanel').addEventListener('toggle', (e) => { rv.setOpen = e.target.open; });
  bindReservationSettings(rs);
  await drawReservations();
}

// Draws the list only: the settings below keep what the owner is typing when a booking comes in.
async function drawReservations() {
  if (!$('#rvBody')) return;
  const seq = ++rvSeq;
  const [from, to] = rvRange();
  let data;
  try {
    data = await api(`/api/staff/reservations?from=${from}&to=${to}`);
  } catch (e) {
    if (seq === rvSeq && $('#rvBody')) $('#rvBody').innerHTML = `<div class="ar-empty"><b>${esc(e.message)}</b></div>`;
    return;
  }
  const body = $('#rvBody');
  if (seq !== rvSeq || !body) return;
  setPending(data.pending);
  rvList = data.list;
  const requests = rv.view === 'requests';
  const list = requests ? data.list.filter((r) => r.status === 'pending') : data.list;
  const live = list.filter(isLive);
  const guests = live.filter((r) => r.status !== 'no_show').reduce((n, r) => n + r.party, 0);
  const today = venueToday();
  const closed = settings.reservations?.closed || [];
  const days = rv.view === 'week' || requests ? [...new Set(list.map((r) => r.day))] : [from];

  const dayBlock = (day) => {
    const rows = list.filter((r) => r.day === day);
    const liveRows = rows.filter(isLive);
    const n = liveRows.length;
    const g = liveRows.reduce((sum, r) => sum + r.party, 0);
    const rel = day === today ? 'Σήμερα' : day === addDay(today, 1) ? 'Αύριο' : '';
    return `<section class="ar-day">
      <h3 class="ar-day-h">${rel ? `<span class="rel">${rel}</span>` : ''}<span class="dn">${esc(dayName(day))}</span>
        ${n ? `<small>${n} ${requests ? (n === 1 ? 'αίτημα' : 'αιτήματα') : n === 1 ? 'κράτηση' : 'κρατήσεις'} · ${people(g)}</small>` : ''}
        ${closed.includes(day) ? '<span class="badge gray">Κλειστό για κρατήσεις</span>' : ''}</h3>
      ${rows.length ? `<div class="ar-list">${[...liveRows, ...rows.filter((r) => !isLive(r))].map(reservationRow).join('')}</div>` : emptyState()}
    </section>`;
  };
  // Nothing to show: what the view means, and what to do next.
  function emptyState() {
    const [title, text] = {
      today: ['Καμία κράτηση για σήμερα', 'Οι νέες κρατήσεις εμφανίζονται εδώ αμέσως, με ήχο.'],
      tomorrow: ['Καμία κράτηση για αύριο', 'Οι νέες κρατήσεις εμφανίζονται εδώ αμέσως, με ήχο.'],
      week: ['Καμία κράτηση τις επόμενες 7 ημέρες', 'Μοιραστείτε τον σύνδεσμο κρατήσεων στο Instagram, στο Google και στο site σας.'],
      requests: ['Κανένα αίτημα σε αναμονή', settings.reservations?.auto
        ? 'Η αυτόματη επιβεβαίωση είναι ενεργή: οι κρατήσεις επιβεβαιώνονται μόνες τους όσο υπάρχουν θέσεις.'
        : 'Όταν ένας πελάτης ζητήσει τραπέζι, το αίτημα εμφανίζεται εδώ για να το επιβεβαιώσετε.'],
      day: ['Καμία κράτηση αυτή την ημέρα', ''],
    }[rv.view];
    return `<div class="ar-empty"><span class="ar-empty-ic">${icon(requests ? 'check' : 'calendar', 24)}</span><b>${title}</b>
      ${text ? `<p>${text}</p>` : ''}
      ${['today', 'week'].includes(rv.view) && settings.bookingUrl ? `<button type="button" class="btn secondary sm" data-copy-booking>${icon('copy', 15)} Αντιγραφή συνδέσμου κρατήσεων</button>` : ''}</div>`;
  }

  body.innerHTML = `
    ${requests ? '' : `<div class="stats ar-stats">
      <div class="stat"><div class="l">Κρατήσεις</div><div class="v">${live.length}</div></div>
      <div class="stat"><div class="l">Άτομα</div><div class="v">${guests}</div></div>
      <div class="stat ${list.some((r) => r.status === 'pending') ? 'warn' : ''}"><div class="l">Εκκρεμή</div><div class="v">${list.filter((r) => r.status === 'pending').length}</div></div>
    </div>`}
    ${days.length ? days.map(dayBlock).join('') : emptyState()}`;
  $$('[data-rv]', body).forEach((b) => b.onclick = () => reservationAction(b.dataset.rv, rvList.find((r) => r.id === Number(b.dataset.id)), b));
  $('[data-copy-booking]', body)?.addEventListener('click', copyBookingUrl);
}

function reservationRow(r) {
  const [label, color] = RES_STATUS[r.status] || [r.status, 'gray'];
  const tel = r.phone.replace(/[^\d+]/g, '');
  const btn = (kind, cls, ic, text) => `<button type="button" class="btn ${cls} sm" data-rv="${kind}" data-id="${r.id}">${ic ? icon(ic, 15) : ''}${text}</button>`;
  const acts = {
    pending: btn('decline', 'danger', 'x', 'Απόρριψη') + btn('confirmed', 'success', 'check', 'Επιβεβαίωση'),
    confirmed: btn('arrived', '', '', 'Ήρθαν') + btn('no_show', 'secondary', '', 'Δεν ήρθαν') + btn('cancel', 'ghost', '', 'Ακύρωση'),
    arrived: btn('undo', 'ghost', 'undo', 'Αναίρεση'),
    no_show: btn('undo', 'ghost', 'undo', 'Αναίρεση'),
  }[r.status] || '';
  return `<article class="ar-row s-${r.status} ${isLive(r) ? '' : 'off'} ${acts ? '' : 'edit-only'}">
    <div class="ar-when"><span class="ar-time">${timeHtml(r.time)}</span>
      <span class="ar-party">${icon('users', 14)}${r.party}<span class="ar-sr"> ${r.party === 1 ? 'άτομο' : 'άτομα'}</span></span></div>
    <div class="ar-who">
      <div class="ar-name"><b>${esc(r.name)}</b>
        <span class="badge ${color}">${r.status === 'cancelled' && r.handledBy === 'guest' ? 'Ακυρώθηκε από τον πελάτη' : label}</span>
        ${r.source === 'staff' ? `<span class="badge gray">${icon('phone', 12)}Τηλεφωνική</span>` : ''}</div>
      <div class="ar-meta">
        ${r.tableLabel ? `<span>${icon('utensils', 14)}${esc(spotName(r.tableKind, r.tableLabel))}</span>` : ''}
        ${r.phone ? `<a href="tel:${esc(tel)}">${icon('phone', 14)}${esc(r.phone)}</a>` : ''}
        ${r.email ? `<a href="mailto:${esc(r.email)}">${icon('message', 14)}${esc(r.email)}</a>` : ''}
        ${r.status === 'pending' && r.createdAt ? `<span>${icon('clock', 14)}${timeAgo(r.createdAt)}</span>` : ''}
      </div>
      ${r.note ? `<p class="ar-note">${esc(r.note)}</p>` : ''}
      ${r.reply ? `<p class="ar-reply"><span>Μήνυμα προς τον πελάτη</span>${esc(r.reply)}</p>` : ''}
    </div>
    <div class="ar-acts">${acts}<button type="button" class="mini" data-rv="edit" data-id="${r.id}" title="Επεξεργασία" aria-label="Επεξεργασία">${icon('edit', 15)}</button></div>
  </article>`;
}

async function reservationAction(kind, r, button) {
  if (!r) return;
  if (kind === 'edit') return reservationSheet(r);
  if (kind === 'decline') return declineSheet(r);
  if (kind === 'cancel' && !confirm('Ακύρωση της κράτησης; Ο πελάτης ενημερώνεται με e-mail, αν το έδωσε.')) return;
  const status = { cancel: 'cancelled', undo: 'confirmed' }[kind] || kind;
  button.disabled = true;
  try {
    await api(`/api/staff/reservations/${r.id}`, { method: 'PUT', body: { status } });
    toast(kind === 'undo' ? 'Αναιρέθηκε' : RES_DONE[status] || 'Αποθηκεύτηκε', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  drawReservations();
}

// Declining a request, with an optional word to the guest (their booking page and e-mail show it).
function declineSheet(r) {
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>Απόρριψη κράτησης</h2><button class="icon-btn" data-close aria-label="Κλείσιμο">${icon('x')}</button></div>
    <p class="ar-sheet-sub"><b>${esc(r.name)}</b> · ${esc(dayName(r.day, { weekday: 'short', day: 'numeric', month: 'short' }))} · ${esc(timeText(r.time))} · ${people(r.party)}</p>
    <label class="field"><span>Μήνυμα προς τον πελάτη (προαιρετικό)</span>
      <textarea class="input" id="dReply" rows="3" maxlength="300" placeholder="${esc(en('Π.χ. Είμαστε γεμάτοι εκείνη την ώρα, αλλά έχουμε τραπέζι λίγο αργότερα.'))}"></textarea></label>
    <p class="muted small">Ο πελάτης το βλέπει στη σελίδα της κράτησής του και στο e-mail, αν το έδωσε.</p>
    <div class="row"><button type="button" class="btn secondary" data-close>Πίσω</button><button type="button" class="btn danger" id="dGo">${icon('x', 16)} Απόρριψη</button></div>`);
  $('#dGo', el).onclick = async () => {
    try {
      await api(`/api/staff/reservations/${r.id}`, { method: 'PUT', body: { status: 'declined', reply: $('#dReply', el).value.trim() } });
      close(); toast(RES_DONE.declined, 'ok'); drawReservations();
    } catch (e) { toast(e.message, 'err'); }
  };
}

// The venue's spots a booking can be given (active, not the pick-up counter).
async function bookingSpots() {
  rvSpots ||= (await api('/api/admin/tables').catch(() => [])).filter((t) => t.active && t.kind !== 'takeaway');
  return rvSpots;
}

// A booking taken by phone (new) or a change to one (edit): day, time, party, contact, table and a word to the guest.
async function reservationSheet(r = null) {
  const spots = await bookingSpots();
  const day0 = r?.day || (['week', 'requests'].includes(rv.view) ? venueToday() : rvRange()[0]);
  const spotOptions = [...spots.map((t) => [t.id, `${spotName(t.kind, t.label)}${t.zone ? ` · ${t.zone}` : ''}`]),
    ...(r?.tableId && !spots.some((t) => t.id === r.tableId) ? [[r.tableId, spotName(r.tableKind, r.tableLabel)]] : [])];
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${r ? 'Επεξεργασία κράτησης' : 'Νέα κράτηση'}</h2><button class="icon-btn" data-close aria-label="Κλείσιμο">${icon('x')}</button></div>
    ${r ? `<p class="ar-sheet-sub"><span class="badge ${(RES_STATUS[r.status] || [])[1] || 'gray'}">${(RES_STATUS[r.status] || [r.status])[0]}</span>
        ${r.source === 'staff' ? 'Τηλεφωνική' : 'Από τον πελάτη'} · <a href="/b/${encodeURIComponent(r.code)}" target="_blank" rel="noopener">Η σελίδα της κράτησης</a></p>`
      : '<p class="ar-sheet-sub">Από το τηλέφωνο ή από κοντά: η κράτηση είναι επιβεβαιωμένη αμέσως. Με e-mail, ο πελάτης παίρνει και επιβεβαίωση.</p>'}
    <div class="ar-pair">
      <label class="field"><span>Ημέρα</span><input class="input" type="date" id="fDay" value="${esc(day0)}" required></label>
      <label class="field"><span>Ώρα</span><input class="input" type="time" id="fTime" value="${esc(r?.time || '')}" required></label>
    </div>
    <div class="ar-tchips" id="fTimes" role="group" aria-label="Ώρες κρατήσεων"></div>
    <div class="ar-pair">
      <div class="field"><span class="lbl" id="fPartyL">Άτομα</span>
        <div class="ar-step"><button type="button" class="icon-btn" data-step="-1" aria-label="Λιγότερα άτομα">${icon('minus', 16)}</button>
          <input class="input" type="number" id="fParty" min="1" max="200" inputmode="numeric" value="${r?.party || 2}" aria-labelledby="fPartyL">
          <button type="button" class="icon-btn" data-step="1" aria-label="Περισσότερα άτομα">${icon('plus', 16)}</button></div></div>
      <label class="field"><span>Θέση</span><select class="input" id="fTable"><option value="">Χωρίς θέση</option>
        ${spotOptions.map(([id, l]) => `<option value="${id}" ${r?.tableId === id ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    </div>
    <div class="two">
      <label class="field"><span>Όνομα</span><input class="input" id="fName" maxlength="60" autocomplete="off" value="${esc(r?.name || '')}"></label>
      <label class="field"><span>Τηλέφωνο</span><input class="input" id="fPhone" type="tel" maxlength="30" autocomplete="off" value="${esc(r?.phone || '')}"></label>
    </div>
    <label class="field"><span>E-mail (προαιρετικό)</span><input class="input" id="fEmail" type="email" maxlength="120" autocomplete="off" value="${esc(r?.email || '')}"></label>
    <label class="field"><span>Σημείωση</span><textarea class="input" id="fNote" rows="2" maxlength="300" placeholder="${esc(en('Π.χ. γενέθλια, καρεκλάκι για μωρό, τραπέζι έξω'))}">${esc(r?.note || '')}</textarea></label>
    ${r ? `<label class="field"><span>Μήνυμα προς τον πελάτη</span><textarea class="input" id="fReply" rows="2" maxlength="300">${esc(r.reply || '')}</textarea>
      <small class="ar-hint">Το βλέπει στη σελίδα της κράτησής του.</small></label>` : ''}
    <button type="button" class="btn block" id="fSave">${r ? 'Αποθήκευση' : `${icon('check', 17)} Καταχώριση κράτησης`}</button>`);
  el.classList.add('ar-sheet');

  // The arrival times of the chosen day by the rules; a time already full for this party is marked.
  const drawTimes = async () => {
    const box = $('#fTimes', el);
    const day = $('#fDay', el).value;
    if (!day) { box.innerHTML = ''; return; }
    const d = await api(`/api/staff/reservations?from=${day}`).catch(() => null);
    if (!d || $('#fDay', el)?.value !== day) return;
    const party = Number($('#fParty', el).value) || 1;
    const held = {};
    for (const x of d.list) if (['pending', 'confirmed', 'arrived'].includes(x.status) && x.id !== r?.id) held[x.time] = (held[x.time] || 0) + x.party;
    box.innerHTML = d.times.map((t) => {
      const full = d.capacity && (held[t] || 0) + party > d.capacity;
      return `<button type="button" class="chip ${$('#fTime', el).value === t ? 'active' : ''} ${full ? 'full' : ''}" data-t="${t}"
        ${full ? 'title="Πλήρες"' : ''}>${esc(timeText(t))}</button>`;
    }).join('');
    $$('[data-t]', box).forEach((b) => b.onclick = () => {
      $('#fTime', el).value = b.dataset.t;
      $$('[data-t]', box).forEach((x) => x.classList.toggle('active', x === b));
    });
    // The chosen time in sight (the row scrolls sideways).
    const on = $('.active', box);
    if (on) box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
  };
  $('#fDay', el).onchange = drawTimes;
  $('#fTime', el).oninput = () => $$('#fTimes [data-t]', el).forEach((x) => x.classList.toggle('active', x.dataset.t === $('#fTime', el).value));
  $$('[data-step]', el).forEach((b) => b.onclick = () => {
    const inp = $('#fParty', el);
    inp.value = Math.min(200, Math.max(1, (Number(inp.value) || 0) + Number(b.dataset.step)));
    drawTimes();
  });
  $('#fParty', el).onchange = drawTimes;
  drawTimes();

  $('#fSave', el).onclick = async () => {
    const body = {
      day: $('#fDay', el).value, time: $('#fTime', el).value, party: Number($('#fParty', el).value), name: $('#fName', el).value.trim(),
      phone: $('#fPhone', el).value.trim(), email: $('#fEmail', el).value.trim(), note: $('#fNote', el).value.trim(),
      tableId: Number($('#fTable', el).value) || null, ...(r ? { reply: $('#fReply', el).value.trim() } : {}),
    };
    if (!body.day) return toast('Μη έγκυρη ημερομηνία', 'err');
    if (!body.time) return toast('Μη έγκυρη ώρα', 'err');
    if (!(body.party >= 1)) return toast('Μη έγκυρος αριθμός ατόμων', 'err');
    if (body.name.length < 2) return toast('Γράψτε το όνομα της κράτησης', 'err');
    const button = $('#fSave', el);
    button.disabled = true;
    try {
      await api(r ? `/api/staff/reservations/${r.id}` : '/api/staff/reservations', { method: r ? 'PUT' : 'POST', body });
      close();
      toast(r ? 'Αποθηκεύτηκε' : 'Η κράτηση καταχωρίστηκε', 'ok');
      // A new booking is shown on its day.
      if (!r && $('#rvDay') && !(rv.view === 'week' && body.day >= venueToday() && body.day <= addDay(venueToday(), 6))) {
        const today = venueToday();
        rv.view = body.day === today ? 'today' : body.day === addDay(today, 1) ? 'tomorrow' : 'day';
        rv.day = body.day;
        $$('[data-view]').forEach((b) => { b.classList.toggle('active', b.dataset.view === rv.view); b.setAttribute('aria-pressed', b.dataset.view === rv.view); });
        $('#rvDay').value = body.day;
      }
      drawReservations();
    } catch (e) { toast(e.message, 'err'); button.disabled = false; }
  };
}

async function copyBookingUrl() {
  try { await navigator.clipboard.writeText(settings.bookingUrl); toast('Ο σύνδεσμος αντιγράφηκε', 'ok'); } catch { $('#rsUrl')?.select(); }
}

// Before reservations are on: what the guests and the owner get.
function reservationIntro() {
  return `<section class="ar-intro">
    <span class="ar-intro-ic" aria-hidden="true">${icon('calendar', 28)}</span>
    <div class="ar-intro-text">
      <h2>Κρατήσεις τραπεζιών από το κινητό</h2>
      <p class="lead">Οι πελάτες κλείνουν τραπέζι μόνοι τους, ακόμη και όταν είστε κλειστά. Εσείς βλέπετε κάθε κράτηση εδώ και την επιβεβαιώνετε με ένα πάτημα.</p>
      <ul>
        <li>${icon('link', 17)}<span><b>Σελίδα κρατήσεων</b> στην αρχική οθόνη του μενού, και σύνδεσμος για Instagram, Google και το site σας.</span></li>
        <li>${icon('message', 17)}<span><b>E-mail στον πελάτη</b> όταν επιβεβαιώνετε, αλλάζετε ή ακυρώνετε την κράτηση.</span></li>
        <li>${icon('bell', 17)}<span><b>Ειδοποίηση με ήχο</b> για κάθε νέα κράτηση, εδώ και στο κινητό σας.</span></li>
      </ul>
      <div class="ar-intro-go"><button type="button" class="btn" id="rsStart">${icon('check', 17)} Ενεργοποίηση κρατήσεων</button>
        <span class="muted small">Ώρες και κανόνες ρυθμίζονται παρακάτω, τώρα ή αργότερα.</span></div>
    </div>
  </section>`;
}

// E.g. "13:00–16:00, Πα Σα 19:00–23:00 · Επιβεβαίωση από εσάς · έως 8 άτομα".
// One line under the settings title: the times (12-hour in the United States), how bookings are confirmed, the party limit.
// Each part is its own text, so the English translation keeps the middle dots as they are.
const rsSummary = (rs) => [rs.hours.map((w) => {
  const days = w.days.length && w.days.length < 7 ? `${w.days.map((d) => DAY_SHORT[d - 1]).join(' ')} ` : '';
  return `${days}${timeText(w.from)}–${timeText(w.to)}`;
}).join(', '), rs.auto ? 'Αυτόματη επιβεβαίωση' : 'Επιβεβαίωση από εσάς', `Παρέες έως ${people(rs.maxParty)}`]
  .filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join(' · ');

function reservationSettingsPanel(rs, open) {
  const leads = LEAD_OPTIONS.some(([v]) => v === rs.lead) ? LEAD_OPTIONS : [...LEAD_OPTIONS, [rs.lead, `${rs.lead}′`]].sort((a, b) => a[0] - b[0]);
  return `<details class="panel ar-set" id="rsPanel" ${open ? 'open' : ''}>
    <summary><span class="ar-set-ic">${icon('sliders', 18)}</span>
      <span class="grow"><b>Ρυθμίσεις κρατήσεων</b><span class="muted small">${rs.enabled ? rsSummary(rs) : 'Ώρες άφιξης, άτομα, κλειστές ημέρες, σύνδεσμος'}</span></span>
      ${icon('chevron', 18, 'ar-chev')}</summary>
    <div class="ar-set-body">
      <label class="switch"><input type="checkbox" id="rsOn" ${rs.enabled ? 'checked' : ''}>
        <span><b>Δέχομαι κρατήσεις από το Kalimenu</b><br><span class="muted small">Οι πελάτες κλείνουν τραπέζι από την αρχική οθόνη του μενού και από τον σύνδεσμο κρατήσεων.</span></span></label>
      <label class="switch"><input type="checkbox" id="rsAuto" ${rs.auto ? 'checked' : ''}>
        <span><b>Αυτόματη επιβεβαίωση</b><br><span class="muted small">Κάθε κράτηση επιβεβαιώνεται αμέσως όσο υπάρχουν θέσεις. Χωρίς αυτήν, κάθε αίτημα περιμένει να το επιβεβαιώσετε εσείς.</span></span></label>

      <h4 class="ar-h">Ώρες άφιξης</h4>
      <p class="muted small ar-p">Από την πρώτη έως την τελευταία ώρα που μπορεί να έρθει κάποιος, χωρίς να περνά τα μεσάνυχτα. Χωρίς ημέρες = κάθε μέρα.</p>
      <div id="rsWins"></div>
      <button type="button" class="btn secondary sm" id="rsAddWin">${icon('plus', 15)} Προσθήκη ωραρίου</button>

      <h4 class="ar-h">Κανόνες</h4>
      <div class="ar-grid">
        <label class="field"><span>Ώρες ανά</span><select class="input" id="rsSlot">
          ${[15, 30, 60].map((m) => `<option value="${m}" ${rs.slot === m ? 'selected' : ''}>${m === 60 ? '1 ώρα' : `${m} λεπτά`}</option>`).join('')}</select>
          <small class="ar-hint">Π.χ. ανά 30 λεπτά: ${['20:00', '20:30', '21:00'].map(timeText).join(', ')}</small></label>
        <label class="field"><span>Μέγιστο άτομα ανά κράτηση</span><input class="input" type="number" id="rsMax" min="1" max="50" value="${rs.maxParty}">
          <small class="ar-hint">Οι μεγαλύτερες παρέες σας τηλεφωνούν.</small></label>
        <label class="field"><span>Άτομα ανά ώρα άφιξης</span><input class="input" type="number" id="rsCap" min="0" max="2000" value="${rs.capacity}">
          <small class="ar-hint">Πόσοι χωρούν να έρθουν την ίδια ώρα. 0 σημαίνει χωρίς όριο.</small></label>
        <label class="field"><span>Ελάχιστη προειδοποίηση</span><select class="input" id="rsLead">
          ${leads.map(([v, l]) => `<option value="${v}" ${rs.lead === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <small class="ar-hint">Πόσο νωρίτερα πρέπει να κλείσει κανείς.</small></label>
        <label class="field"><span>Ημέρες μπροστά</span><input class="input" type="number" id="rsAhead" min="1" max="365" value="${rs.ahead}">
          <small class="ar-hint">Έως πόσες ημέρες νωρίτερα δέχεστε κρατήσεις.</small></label>
      </div>

      <h4 class="ar-h">Κλειστές ημερομηνίες</h4>
      <p class="muted small ar-p">Αργίες ή ιδιωτικές εκδηλώσεις: αυτές τις ημέρες δεν δέχεστε κρατήσεις.</p>
      <div class="ar-closed-add"><input class="input" type="date" id="rsClosedDay" min="${venueToday()}" aria-label="Κλειστή ημερομηνία">
        <button type="button" class="btn secondary sm" id="rsClosedAdd">${icon('plus', 15)} Προσθήκη</button></div>
      <div class="ar-closed" id="rsClosed"></div>

      <h4 class="ar-h">Σημείωμα για τους πελάτες</h4>
      <label class="field"><span class="ar-sr">Σημείωμα για τους πελάτες</span>
        <textarea class="input" id="rsNote" rows="2" maxlength="300" placeholder="${esc(en('Π.χ. πόση ώρα κρατάτε το τραπέζι ή πότε να σας τηλεφωνούν οι μεγάλες παρέες.'))}">${esc(rs.note)}</textarea>
        <small class="ar-hint">Εμφανίζεται στη σελίδα κρατήσεων, πάνω από τη φόρμα.</small></label>

      <h4 class="ar-h">Σύνδεσμος κρατήσεων</h4>
      <p class="muted small ar-p">Βάλτε τον στο Instagram, στο Google Maps και στο site σας. Από το μενού οι πελάτες βρίσκουν την κράτηση στην αρχική οθόνη.</p>
      <div class="copy-row"><input class="input" id="rsUrl" readonly value="${esc(settings.bookingUrl || '')}" aria-label="Σύνδεσμος κρατήσεων">
        <button type="button" class="btn secondary sm" id="rsCopy">${icon('copy', 15)} Αντιγραφή</button>
        <a class="btn secondary sm" href="${esc(settings.bookingUrl || '#')}" target="_blank" rel="noopener">${icon('external', 15)} Άνοιγμα</a></div>

      <div class="ar-save"><button type="button" class="btn" id="rsSave">Αποθήκευση</button></div>
    </div>
  </details>`;
}

function bindReservationSettings(rs) {
  const today = venueToday();
  let wins = rs.hours.length ? rs.hours.map((w) => ({ ...w })) : [{ days: [], from: '19:00', to: '23:00' }];
  let closed = rs.closed.filter((d) => d >= today);
  const readWins = () => { wins = $$('#rsWins .ar-win').map((row) => readWindow(row)); return wins; };
  const drawWins = () => {
    $('#rsWins').innerHTML = wins.map((w, i) => `<div class="ar-win">${windowEditor(`rsw${i}`, w, { hint: false })}
      ${wins.length > 1 ? `<button type="button" class="mini" data-rmw="${i}" title="Αφαίρεση" aria-label="Αφαίρεση">${icon('trash', 15)}</button>` : ''}</div>`).join('');
    $('#rsAddWin').hidden = wins.length >= 6;
    $$('[data-rmw]').forEach((b) => b.onclick = () => { readWins(); wins.splice(Number(b.dataset.rmw), 1); drawWins(); });
  };
  const drawClosed = () => {
    $('#rsClosed').innerHTML = closed.map((d) => `<span class="chip">${esc(dayName(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}
      <button type="button" data-rmc="${d}" aria-label="Αφαίρεση" title="Αφαίρεση">${icon('x', 13)}</button></span>`).join('')
      || '<span class="muted small">Καμία κλειστή ημερομηνία.</span>';
    $$('[data-rmc]').forEach((b) => b.onclick = () => { closed = closed.filter((d) => d !== b.dataset.rmc); drawClosed(); });
  };
  drawWins();
  drawClosed();
  $('#rsAddWin').onclick = () => { readWins(); wins.push({ days: [], from: '19:00', to: '23:00' }); drawWins(); };
  $('#rsClosedAdd').onclick = () => {
    const d = $('#rsClosedDay').value;
    if (!d) return $('#rsClosedDay').focus();
    if (!closed.includes(d)) closed = [...closed, d].sort();
    $('#rsClosedDay').value = '';
    drawClosed();
  };
  $('#rsCopy').onclick = copyBookingUrl;

  async function save() {
    const hours = readWins();
    if (!hours.length || hours.some((w) => !w.from || !w.to || w.to < w.from)) {
      return toast('Συμπληρώστε τις ώρες άφιξης: η τελευταία ώρα πρέπει να είναι μετά την πρώτη και πριν τα μεσάνυχτα.', 'err');
    }
    const reservations = {
      enabled: $('#rsOn').checked, auto: $('#rsAuto').checked, hours, slot: Number($('#rsSlot').value),
      maxParty: Number($('#rsMax').value) || rs.maxParty, capacity: Math.max(0, Number($('#rsCap').value) || 0),
      lead: Number($('#rsLead').value), ahead: Number($('#rsAhead').value) || rs.ahead, closed, note: $('#rsNote').value.trim(),
    };
    try {
      settings = await api('/api/admin/settings', { method: 'PUT', body: { reservations } });
      toast(reservations.enabled && !rs.enabled ? 'Οι κρατήσεις ενεργοποιήθηκαν' : 'Οι ρυθμίσεις κρατήσεων αποθηκεύτηκαν', 'ok');
      renderReservations();
      refreshPending();
    } catch (e) { toast(e.message, 'err'); }
  }
  $('#rsSave').onclick = save;
  // From the intro: one tap turns reservations on, with what the form below shows.
  $('#rsStart')?.addEventListener('click', () => { $('#rsOn').checked = true; save(); });
}

// ---------------------------------------------------------------------------
// Subscription state and first steps after sign-up
// ---------------------------------------------------------------------------
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 86400_000));

function planBanner() {
  const v = settings.venue;
  if (v.isDemo) return '';
  const name = v.features.name;
  if (v.status === 'trialing' && v.effectivePlan) {
    const d = daysLeft(v.trialEndsAt);
    return `<div class="plan-banner"><span>Δωρεάν δοκιμή του πλάνου <b>${esc(name)}</b>: απομένουν <b>${d} ${d === 1 ? 'ημέρα' : 'ημέρες'}</b>. Δεν χρειάζεται κάρτα μέχρι τότε.</span>
      <a class="btn sm" href="?tab=billing" data-go="billing">Επιλογή πλάνου</a></div>`;
  }
  if (v.status === 'past_due') {
    return `<div class="plan-banner warn"><span>Η τελευταία πληρωμή της συνδρομής απέτυχε. Ενημερώστε την κάρτα σας για να μη διακοπούν οι παραγγελίες.</span>
      <a class="btn sm" href="?tab=billing" data-go="billing">Συνδρομή</a></div>`;
  }
  if (!v.effectivePlan) {
    const why = v.status === 'paused' ? 'Η συνδρομή είναι σε πάγωμα.' : v.status === 'trialing' ? 'Η δωρεάν δοκιμή έληξε.' : 'Δεν υπάρχει ενεργή συνδρομή.';
    return `<div class="plan-banner warn"><span>${why} Οι πελάτες δεν βλέπουν το μενού όταν σκανάρουν τα QR. Όλα τα δεδομένα σας είναι αποθηκευμένα και τα QR ξαναδουλεύουν μόλις ενεργοποιήσετε συνδρομή.</span>
      <a class="btn sm" href="?tab=billing" data-go="billing">${v.status === 'paused' ? 'Επανενεργοποίηση' : 'Επιλογή πλάνου'}</a></div>`;
  }
  return '';
}

function setupChecklist(spots, menu, stats) {
  const v = settings.venue;
  let hidden = false;
  try { hidden = localStorage.getItem(`setupDone:${v.slug}`) === '1'; } catch { /* private mode */ }
  if (v.isDemo || hidden) return '';
  const r = settings.restaurant || {};
  const steps = [
    [!!(r.phone || r.address || r.logoUrl), 'Στοιχεία και λογότυπο', 'Διεύθυνση, τηλέφωνο, ωράριο, Wi-Fi και λογότυπο.', 'store'],
    [menu.items.length > 0, 'Το μενού σας', menu.items.length ? `${menu.items.length} πιάτα. Αν ξεκινήσατε με το δείγμα, αλλάξτε ή διαγράψτε ό,τι δεν ισχύει.` : 'Προσθέστε κατηγορίες και πιάτα.', 'menu'],
    [spots.length > 0, 'Θέσεις και QR', `${spots.length} θέσεις. Τυπώστε τα QR σε αυτοκόλλητα ή επιτραπέζιες κάρτες.`, 'tables'],
    [false, 'Το προσωπικό σας', 'Στείλτε στους σερβιτόρους τον σύνδεσμο σύνδεσης και το PIN τους.', 'settings'],
    [stats.orders > 0, 'Δοκιμαστική παραγγελία', 'Σκανάρετε ένα QR με το κινητό σας και στείλτε μια παραγγελία.', 'dash'],
    [!!settings.reservations?.enabled, 'Κρατήσεις τραπεζιών (προαιρετικό)', 'Οι πελάτες κλείνουν τραπέζι από το μενού και εσείς επιβεβαιώνετε με ένα πάτημα.', 'reservations'],
    // Phone payments (Viva) are offered in Greece only for now.
    ...(L10N.market === 'us' ? [] : [[settings.payments?.provider !== 'off', 'Πληρωμές από το κινητό (προαιρετικό)',
      settings.payments?.isv?.accountId && !settings.payments?.isv?.merchantId ? 'Ολοκληρώστε την εγγραφή σας στη Viva.'
        : 'Συνδέστε τη Viva για να πληρώνουν οι πελάτες με κάρτα, Apple Pay ή Google Pay.', 'settings']]),
  ];
  return `<div class="panel setup" id="setup">
    <div class="setup-head"><h3>Πρώτα βήματα</h3><button class="btn ghost sm" id="hideSetup">Απόκρυψη</button></div>
    <ol>${steps.map(([done, title, text, target]) => `<li class="${done ? 'done' : ''}">
      <span class="tick">${done ? icon('check', 14) : ''}</span>
      <div><b>${title}</b><p class="muted small">${text}</p></div>
      ${target !== 'dash' ? `<a class="btn secondary sm" href="?tab=${target}" data-go="${target}">Άνοιγμα</a>` : ''}
    </li>`).join('')}</ol>
  </div>`;
}

const PLAN_ORDER = ['pro', 'plus'];
const STATUS_TEXT = { trialing: 'Δωρεάν δοκιμή', active: 'Ενεργή', past_due: 'Εκκρεμεί πληρωμή', paused: 'Σε πάγωμα', canceled: 'Ακυρώθηκε' };

async function renderBilling() {
  let acc;
  try { acc = await api('/api/account'); } catch (e) {
    $('#app').innerHTML = `<div class="panel narrow"><h3>Συνδρομή</h3><p>${esc(e.message)}</p>
      <a class="btn" href="/login">Σύνδεση ιδιοκτήτη</a></div>`;
    return;
  }
  const v = acc.venue;
  const params = new URLSearchParams(location.search);
  if (params.get('checkout') === 'success') toast('Ευχαριστούμε! Η συνδρομή ενεργοποιείται σε λίγα δευτερόλεπτα.', 'ok');
  let interval = v.interval || 'month';
  const limits = (p) => [p.maxSpots ? `Έως ${p.maxSpots} θέσεις με QR` : 'Πάνω από 50 θέσεις με QR, χωρίς όριο',
    'Όλες οι δυνατότητες: παραγγελία, πληρωμή από το κινητό, πόστα, happy hour', 'Τραπέζια, δωμάτια και ξαπλώστρες', 'Μενού σε 8 γλώσσες, δική σας εμφάνιση'];
  const paidNow = ['active', 'past_due'].includes(v.status);

  const draw = () => {
    $('#app').innerHTML = `${planBanner()}
    <div class="panel">
      <h3>Η συνδρομή σας</h3>
      <div class="kv"><span>Πλάνο</span><b>${esc(acc.plans[v.plan]?.name || 'Kalimenu')}${v.effectivePlan ? '' : ' <span class="muted">(ανενεργό)</span>'}</b></div>
      <div class="kv"><span>Κατάσταση</span><b>${STATUS_TEXT[v.status] || v.status}${v.status === 'trialing' ? ` · λήγει ${new Date(v.trialEndsAt).toLocaleDateString(L10N.locale)}` : ''}</b></div>
      ${paidNow ? `<div class="kv"><span>Χρέωση</span><b>${v.interval === 'year' ? 'Ετήσια' : 'Μηνιαία'}</b></div>` : ''}
      <div class="kv"><span>Χρήση</span><b>${acc.usage.items} πιάτα · ${acc.usage.spots} θέσεις</b></div>
      <div class="kv"><span>Λογαριασμός ιδιοκτήτη</span><b>${esc(acc.email)}</b></div>
      <div class="links" style="margin-top:1rem">
        ${acc.billing.customer ? '<button class="btn secondary sm" id="portal">Κάρτα, τιμολόγια, ακύρωση</button>' : ''}
        ${paidNow ? '<button class="btn secondary sm" id="pause">Πάγωμα για τη χειμερινή περίοδο</button>' : ''}
        ${v.status === 'paused' ? '<button class="btn sm" id="resume">Επανενεργοποίηση</button>' : ''}
      </div>
      ${acc.billing.demo ? '<p class="muted small">Δοκιμαστική λειτουργία: δεν έχουν οριστεί κλειδιά Stripe, οπότε η επιλογή πλάνου ενεργοποιείται χωρίς πληρωμή.</p>' : ''}
    </div>
    <div class="seg" style="margin-top:1rem">
      <button data-int="month" class="${interval === 'month' ? 'active' : ''}">Μηνιαία</button>
      <button data-int="year" class="${interval === 'year' ? 'active' : ''}">Ετήσια (2 μήνες δώρο)</button>
    </div>
    <div class="plan-cards">${PLAN_ORDER.map((k) => {
      const p = acc.plans[k];
      const price = interval === 'year' ? `${euro(p.month * 10)}<small>/έτος</small>` : `${euro(p.month)}<small>/μήνα</small>`;
      const current = paidNow && v.plan === k && v.interval === interval;
      return `<div class="plan-card ${current ? 'current' : ''}">
        <h4>${esc(p.name)}</h4><div class="price">${price}</div><p class="muted small">+ ΦΠΑ 24%</p>
        <ul>${limits(p).map((l) => `<li>${l}</li>`).join('')}</ul>
        ${current ? '<span class="badge">Τρέχον πλάνο</span>'
          : `<button class="btn sm block" data-plan="${k}">${paidNow ? 'Αλλαγή σε αυτό' : v.status === 'trialing' && v.effectivePlan ? 'Επιλογή (χρέωση μετά τη δοκιμή)' : 'Επιλογή και πληρωμή'}</button>`}
      </div>`;
    }).join('')}</div>
    <p class="muted small">Η πληρωμή γίνεται με κάρτα μέσω Stripe. Μπορείτε να ακυρώσετε ή να παγώσετε όποτε θέλετε.</p>
    <div class="panel" style="margin-top:1rem">
      <h3>Τα καταστήματά σας</h3>
      <div id="myVenues" class="muted small">…</div>
      <details style="margin-top:.6rem"><summary><b>Νέο κατάστημα</b> <span class="muted small">(π.χ. δεύτερη ταβέρνα ή beach bar, με δική του συνδρομή και ${acc.trialDays} ημέρες δοκιμή)</span></summary>
        <div class="two" style="margin-top:.6rem">
          <label class="field"><span>Όνομα</span><input class="input" id="nvName" maxlength="80"></label>
          <label class="field"><span>Τραπέζια</span><input class="input" id="nvTables" type="number" min="0" max="100" value="10"></label>
          <label class="field"><span>Δωμάτια</span><input class="input" id="nvRooms" type="number" min="0" max="300" value="0"></label>
          <label class="field"><span>Ξαπλώστρες</span><input class="input" id="nvSunbeds" type="number" min="0" max="300" value="0"></label>
        </div>
        <button class="btn sm" id="nvCreate">Δημιουργία</button>
      </details>
    </div>
    <div class="panel" style="margin-top:1rem">
      <h3>Τα δεδομένα σας</h3>
      <p class="muted small" style="margin-top:0">Κατεβάστε όλα τα δεδομένα του καταστήματος (μενού, θέσεις, παραγγελίες, αποδείξεις) σε αρχείο JSON,
        ή διαγράψτε οριστικά τον λογαριασμό. <a href="/terms" target="_blank">Όροι</a> · <a href="/privacy" target="_blank">Απόρρητο</a> ·
        <a href="/dpa" target="_blank">Επεξεργασία δεδομένων</a></p>
      <div class="links">
        <a class="btn secondary sm" href="/api/account/export">Λήψη δεδομένων</a>
        <button class="btn danger sm" id="deleteAccount">Διαγραφή λογαριασμού</button>
      </div>
    </div>`;

    $$('[data-int]').forEach((b) => b.onclick = () => { interval = b.dataset.int; draw(); });
    $$('[data-plan]').forEach((b) => b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api('/api/account/checkout', { method: 'POST', body: { plan: b.dataset.plan, interval } });
        if (r.url) { location.href = r.url; return; }
        toast(r.updated ? 'Το πλάνο άλλαξε' : 'Το πλάνο ενεργοποιήθηκε', 'ok');
        render();
      } catch (e) { toast(e.message, 'err'); b.disabled = false; }
    });
    $('#portal')?.addEventListener('click', async () => {
      try { location.href = (await api('/api/account/portal', { method: 'POST' })).url; } catch (e) { toast(e.message, 'err'); }
    });
    const pause = (paused) => async () => {
      if (paused && !confirm('Κατά το πάγωμα δεν χρεώνεστε και οι πελάτες δεν βλέπουν το μενού. Μενού, QR και ιστορικό μένουν αποθηκευμένα για την επόμενη σεζόν. Συνέχεια;')) return;
      try { await api('/api/account/pause', { method: 'POST', body: { paused } }); toast(paused ? 'Η συνδρομή πάγωσε' : 'Η συνδρομή ενεργοποιήθηκε', 'ok'); render(); }
      catch (e) { toast(e.message, 'err'); }
    };
    api('/api/account/venues').then(({ venues }) => {
      $('#myVenues').innerHTML = venues.map((x) => `<div class="kv"><span>${esc(x.name)}${x.current ? ' (τρέχον)' : ''}</span>
        <b>${esc(acc.plans[x.plan]?.name || '')} · ${STATUS_TEXT[x.status] || x.status}
        ${x.current ? '' : ` <button class="btn secondary sm" data-switch="${x.id}">Άνοιγμα</button>`}</b></div>`).join('');
      $$('[data-switch]').forEach((b) => b.onclick = async () => {
        location.href = (await api(`/api/account/venues/${b.dataset.switch}/switch`, { method: 'POST' })).next;
      });
    }).catch(() => {});
    $('#nvCreate').onclick = async () => {
      try {
        const r = await api('/api/account/venues', { method: 'POST', body: {
          business: $('#nvName').value, tables: $('#nvTables').value, rooms: $('#nvRooms').value, sunbeds: $('#nvSunbeds').value } });
        location.href = r.next;
      } catch (e) { toast(e.message, 'err'); }
    };
    $('#deleteAccount').onclick = async () => {
      if (!confirm('Θα διαγραφούν οριστικά το μενού, οι θέσεις, οι παραγγελίες και οι αποδείξεις, και θα ακυρωθεί η συνδρομή. Τα QR θα σταματήσουν να λειτουργούν. Συνέχεια;')) return;
      const password = prompt('Για επιβεβαίωση γράψτε τον κωδικό σας:');
      if (!password) return;
      try {
        const r = await api('/api/account', { method: 'DELETE', body: { password } });
        alert(r.next ? 'Το κατάστημα διαγράφηκε.' : 'Ο λογαριασμός διαγράφηκε.');
        location.href = r.next || '/';
      } catch (e) { toast(e.message, 'err'); }
    };
    $('#pause')?.addEventListener('click', pause(true));
    $('#resume')?.addEventListener('click', pause(false));
  };
  draw();
}

// ---------------------------------------------------------------------------
// Order history (stored in the database) + CSV export
// ---------------------------------------------------------------------------
const STATUS_LABEL = { pending: 'Αναμονή έγκρισης', accepted: 'Εγκρίθηκε', preparing: 'Ετοιμάζεται', ready: 'Έτοιμη',
  served: 'Σερβιρίστηκε', rejected: 'Απορρίφθηκε' };
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hist = { from: isoDay(new Date(Date.now() - 6 * 86400_000)), to: isoDay(new Date()), status: '' };

async function renderHistory() {
  const qs = new URLSearchParams({ from: hist.from, to: hist.to, ...(hist.status ? { status: hist.status } : {}), ...(hist.channel ? { channel: hist.channel } : {}) });
  const { orders, summary } = await api(`/api/admin/orders?${qs}`);
  const when = (iso) => new Date(iso).toLocaleString(L10N.locale, { day: '2-digit', month: '2-digit', year: 'numeric', ...hm() });
  $('#app').innerHTML = `
    <div class="filters">
      <label>Από<input class="input" type="date" id="hFrom" value="${hist.from}"></label>
      <label>Έως<input class="input" type="date" id="hTo" value="${hist.to}"></label>
      <label>Κατάσταση<select class="input" id="hStatus">
        <option value="">Όλες</option>
        ${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${hist.status === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select></label>
      <label>Είδος<select class="input" id="hChannel">
        <option value="">Όλες</option>
        <option value="table" ${hist.channel === 'table' ? 'selected' : ''}>Στις θέσεις</option>
        <option value="takeaway" ${hist.channel === 'takeaway' ? 'selected' : ''}>Παραλαβή (takeaway)</option>
      </select></label>
      <a class="btn secondary sm" id="csv" href="/api/admin/orders.csv?${qs}">Εξαγωγή σε Excel (CSV)</a>
    </div>
    <div class="stats">
      <div class="stat"><div class="l">Παραγγελίες</div><div class="v">${summary.count}</div></div>
      <div class="stat"><div class="l">Σύνολο</div><div class="v">${euro(summary.revenue)}</div></div>
      <div class="stat"><div class="l">Μέση παραγγελία</div><div class="v">${euro(summary.count ? Math.round(summary.revenue / summary.count) : 0)}</div></div>
      <div class="stat"><div class="l">Απορρίφθηκαν</div><div class="v">${summary.rejected}</div></div>
    </div>
    <div class="table-wrap">
      <table class="data cards-hist">
        <thead><tr><th>#</th><th>Ημερομηνία</th><th>Θέση</th><th>Πιάτα</th><th>Γλώσσα</th><th>Κατάσταση</th><th class="num">Σύνολο</th></tr></thead>
        <tbody>
          ${orders.length ? orders.map((o) => `<tr>
            <td>${o.id}</td>
            <td style="white-space:nowrap">${when(o.createdAt)}</td>
            <td style="white-space:nowrap">${esc(spotName(o.tableKind, o.tableLabel))}${o.customer ? `<br><span class="muted small">${esc(o.customer.name)} · ${esc(o.customer.phone)}${o.customer.pickupAt ? ` · ${when(o.customer.pickupAt)}` : ''}</span>` : ''}</td>
            <td class="items">${o.items.map((i) => `${i.qty}× ${esc(itemName(i.name))}${optionNames(i) ? ` (${esc(optionNames(i))})` : ''}`).join(', ')}${o.note ? `<br><i>${esc(o.note)}</i>` : ''}
              ${o.takenBy ? `<br><span class="muted small">Καταχώριση: ${esc(o.takenBy)}</span>` : ''}
              ${o.voids.map((v) => `<br><span class="voided">Αφαιρέθηκε ${v.qty}× ${esc(itemName(v.name))} (${euro(v.qty * v.price)}) · ${esc(v.by)}${v.reason ? ` · ${esc(v.reason)}` : ''}</span>`).join('')}</td>
            <td>${esc(o.lang.toUpperCase())}</td>
            <td><span class="badge ${o.status === 'rejected' ? 'red' : o.status === 'served' ? 'green' : 'gray'}">${STATUS_LABEL[o.status]}</span>${o.paid ? ' <span class="badge green">Εξοφλήθηκε</span>' : ''}</td>
            <td class="num">${euro(o.total)}</td>
          </tr>`).join('') : '<tr><td colspan="7" class="muted" style="text-align:center;padding:2rem">Δεν υπάρχουν παραγγελίες σε αυτό το διάστημα.</td></tr>'}
        </tbody>
      </table>
    </div>
    <p class="muted small">Όλες οι παραγγελίες αποθηκεύονται μόνιμα στη βάση δεδομένων. Εμφανίζονται έως 2.000 ανά αναζήτηση.</p>`;
  const apply = () => { hist.from = $('#hFrom').value; hist.to = $('#hTo').value; hist.status = $('#hStatus').value; hist.channel = $('#hChannel').value; renderHistory(); };
  ['#hFrom', '#hTo', '#hStatus', '#hChannel'].forEach((sel) => $(sel).addEventListener('change', apply));
}

// ---------------------------------------------------------------------------
// Receipts (stored bills) – reprint, guest copy, link to the legal receipt number
// ---------------------------------------------------------------------------
const PAY_LABEL = { cash: 'Μετρητά', card: 'Κάρτα', online: 'Online', room: 'Χρέωση δωματίου' };
const rec = { from: isoDay(new Date(Date.now() - 6 * 86400_000)), to: isoDay(new Date()) };

async function renderReceipts() {
  const qs = new URLSearchParams(rec);
  const { receipts, summary } = await api(`/api/admin/receipts?${qs}`);
  const when = (iso) => new Date(iso).toLocaleString(L10N.locale, { day: '2-digit', month: '2-digit', year: 'numeric', ...hm() });
  $('#app').innerHTML = `
    <div class="filters">
      <label>Από<input class="input" type="date" id="rFrom" value="${rec.from}"></label>
      <label>Έως<input class="input" type="date" id="rTo" value="${rec.to}"></label>
      <a class="btn secondary sm" href="/api/admin/receipts.csv?${qs}">Εξαγωγή σε Excel (CSV)</a>
    </div>
    <div class="stats">
      <div class="stat"><div class="l">Αποδείξεις</div><div class="v">${summary.count}</div></div>
      <div class="stat"><div class="l">Σύνολο</div><div class="v">${euro(summary.total)}</div></div>
      <div class="stat"><div class="l">Μετρητά</div><div class="v">${euro(summary.byPayment.cash)}</div></div>
      <div class="stat"><div class="l">Κάρτα / Online</div><div class="v">${euro(summary.byPayment.card + summary.byPayment.online)}</div></div>
    </div>
    <div class="table-wrap">
      <table class="data cards-rec">
        <thead><tr><th>Αριθμός</th><th>Ημερομηνία</th><th>Θέση</th><th>Πληρωμή</th><th>Αρ. απόδειξης ταμειακής / ΜΑΡΚ</th><th class="num">Σύνολο</th><th></th></tr></thead>
        <tbody>
          ${receipts.length ? receipts.map((r) => `<tr>
            <td><b>${esc(r.number)}</b></td>
            <td style="white-space:nowrap">${when(r.createdAt)}</td>
            <td style="white-space:nowrap">${esc(spotName(r.tableKind, r.tableLabel))}</td>
            <td>${PAY_LABEL[r.payment] || esc(r.payment)}</td>
            <td><input class="input fiscal" data-rid="${r.id}" value="${esc(r.fiscalRef)}" placeholder="—" maxlength="80"></td>
            <td class="num">${euro(r.total)}</td>
            <td style="white-space:nowrap"><a class="btn secondary sm" href="/staff/print/receipt/${r.id}" target="_blank">Εκτύπωση</a>
              <a class="btn ghost sm" href="/r/${esc(r.token)}" target="_blank">Αντίγραφο πελάτη</a></td>
          </tr>`).join('') : '<tr><td colspan="7" class="muted" style="text-align:center;padding:2rem">Δεν υπάρχουν αποδείξεις σε αυτό το διάστημα.</td></tr>'}
        </tbody>
      </table>
    </div>
    <p class="muted small">Οι αποδείξεις δημιουργούνται όταν ο σερβιτόρος κάνει «Εξόφληση και κλείσιμο» και αποθηκεύονται μόνιμα.
      Δεν αποτελούν φορολογικά στοιχεία· συμπληρώστε τον αριθμό ή το ΜΑΡΚ της νόμιμης απόδειξης από το ταμείο σας για αντιστοίχιση.</p>`;
  const apply = () => { rec.from = $('#rFrom').value; rec.to = $('#rTo').value; renderReceipts(); };
  ['#rFrom', '#rTo'].forEach((sel) => $(sel).addEventListener('change', apply));
  $$('.fiscal').forEach((inp) => inp.addEventListener('change', async () => {
    try { await api(`/api/staff/receipts/${inp.dataset.rid}`, { method: 'PUT', body: { fiscalRef: inp.value } }); toast('Αποθηκεύτηκε', 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  }));
}

// ---------------------------------------------------------------------------
// Menu editor
// ---------------------------------------------------------------------------
let menu = null;
async function renderMenu() {
  menu = await api('/api/admin/menu');
  const { categories, items } = menu;
  const noPhoto = items.filter((i) => !i.image_url).length;
  $('#app').innerHTML = `
    <div class="panel offers">
      <div><b>Πιάτο ημέρας / ανακοίνωση</b><span class="muted small">${settings.announcement?.active ? esc(settings.announcement.text?.el || 'Ενεργό') : 'Ανενεργό'}</span></div>
      <div><b>Happy hour</b><span class="muted small">${settings.happyHour?.enabled ? esc(describeWindow(settings.happyHour)) : 'Ανενεργό'}</span></div>
      <button class="btn secondary sm" id="offers">Ρύθμιση προσφορών</button>
    </div>
    <div class="toolbar">
      <button class="btn" id="addCat">Νέα κατηγορία</button>
      ${noPhoto ? `<span class="muted small">${noPhoto} από ${items.length} πιάτα δεν έχουν φωτογραφία. Οι φωτογραφίες αυξάνουν σημαντικά τις παραγγελίες.</span>` : ''}
    </div>
    ${categories.map((c, ci) => {
      const list = items.filter((i) => i.category_id === c.id);
      return `<div class="cat-block">
        <div class="cat-head">
          <h3>${esc(itemName(c.name))} ${c.active ? '' : '<span class="badge gray">Κρυφή</span>'}<span class="muted small"> · ${list.length} πιάτα
            · ${esc(menu.stations.find((st) => st.id === c.station)?.name || 'Κουζίνα')}${c.schedule ? ` · ${esc(describeWindow(c.schedule))}` : ''}${c.zones?.length ? ` · ${esc(c.zones.join(', '))}` : ''}</span></h3>
          <button class="mini" data-cmove="${ci}" data-dir="-1" title="Πάνω">${icon('up', 15)}</button>
          <button class="mini" data-cmove="${ci}" data-dir="1" title="Κάτω">${icon('down', 15)}</button>
          <button class="mini" data-cedit="${c.id}" title="Επεξεργασία">${icon('edit', 15)}</button>
          <button class="btn sm" data-iadd="${c.id}">Πιάτο</button>
        </div>
        ${list.map((i, ii) => `<div class="list-item rich ${i.available ? '' : 'off'}">
          <div class="thumb-sm">${i.image_url ? `<img src="${esc(i.image_url)}" alt="" onerror="this.remove()">` : icon('image', 18)}</div>
          <div class="grow"><b>${esc(itemName(i.name))}</b>
            <span class="muted small">${esc(itemName(i.description))}</span>
            <div class="langs-mini">${settings.languages.map((l) => `<span class="${i.name[l] ? 'ok' : ''}" title="${LANGUAGES[l].name}">${LANGUAGES[l].short}</span>`).join('')}</div>
          </div>
          <b class="price lead2">${euro(i.price_cents)}${i.happy_price_cents != null ? `<small class="muted"> HH ${euro(i.happy_price_cents)}</small>` : ''}
            ${i.stock != null ? `<small class="badge ${i.stock ? 'gray' : 'red'}">${i.stock} μερ.</small>` : ''}</b>
          <label class="toggle" title="Διαθέσιμο"><input type="checkbox" data-avail="${i.id}" ${i.available ? 'checked' : ''}><span></span></label>
          <button class="mini" data-imove="${c.id}:${ii}" data-dir="-1">${icon('up', 15)}</button>
          <button class="mini" data-imove="${c.id}:${ii}" data-dir="1">${icon('down', 15)}</button>
          <button class="mini" data-iedit="${i.id}">${icon('edit', 15)}</button>
        </div>`).join('') || '<div class="list-item muted">Δεν υπάρχουν πιάτα σε αυτή την κατηγορία.</div>'}
      </div>`;
    }).join('')}`;

  $('#addCat').onclick = () => editCategory();
  $('#offers').onclick = editOffers;
  $$('[data-cedit]').forEach((b) => b.onclick = () => editCategory(categories.find((c) => c.id === Number(b.dataset.cedit))));
  $$('[data-iadd]').forEach((b) => b.onclick = () => editItem(null, Number(b.dataset.iadd)));
  $$('[data-iedit]').forEach((b) => b.onclick = () => editItem(items.find((i) => i.id === Number(b.dataset.iedit))));
  $$('[data-avail]').forEach((c) => c.onchange = async () => {
    await api(`/api/staff/items/${c.dataset.avail}/available`, { method: 'POST', body: { available: c.checked } });
    toast(c.checked ? 'Διαθέσιμο' : 'Εξαντλημένο', 'ok');
    renderMenu();
  });
  $$('[data-cmove]').forEach((b) => b.onclick = () => move('categories', categories.map((c) => c.id), Number(b.dataset.cmove), Number(b.dataset.dir)));
  $$('[data-imove]').forEach((b) => b.onclick = () => {
    const [cid, idx] = b.dataset.imove.split(':').map(Number);
    const ids = items.filter((i) => i.category_id === cid).map((i) => i.id);
    const others = items.filter((i) => i.category_id !== cid).map((i) => i.id);
    move('items', ids, idx, Number(b.dataset.dir), others);
  });
}

async function move(kind, ids, idx, dir, rest = []) {
  const j = idx + dir;
  if (j < 0 || j >= ids.length) return;
  [ids[idx], ids[j]] = [ids[j], ids[idx]];
  await api('/api/admin/reorder', { method: 'POST', body: { kind, ids: [...rest, ...ids] } });
  renderMenu();
}

function editOffers() {
  const a = settings.announcement || {};
  const h = settings.happyHour || {};
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>Προσφορές</h2><button class="icon-btn" data-close>${icon('x')}</button></div>
    <h3>Πιάτο ημέρας / ανακοίνωση</h3>
    <p class="muted small" style="margin-top:0">Εμφανίζεται στην κορυφή του μενού. Αν διαλέξετε πιάτο, ο πελάτης το ανοίγει με ένα πάτημα.</p>
    <label class="switch"><input type="checkbox" id="aOn" ${a.active ? 'checked' : ''}> Ενεργό</label>
    ${i18nEditor([{ key: 'text', label: 'Κείμενο', max: 200 }], { text: a.text || {} })}
    <label class="field"><span>Πιάτο (προαιρετικό)</span><select class="input" id="aItem"><option value="">—</option>
      ${menu.items.map((i) => `<option value="${i.id}" ${a.itemId === i.id ? 'selected' : ''}>${esc(itemName(i.name))}</option>`).join('')}</select></label>
    <h3>Happy hour</h3>
    <p class="muted small" style="margin-top:0">Στις ώρες αυτές ισχύει η «Τιμή happy hour» των πιάτων που την έχουν, με διαγραμμένη την κανονική τιμή.</p>
    <label class="switch"><input type="checkbox" id="hOn" ${h.enabled ? 'checked' : ''}> Ενεργό</label>
    ${windowEditor('hh', h)}
    <button class="btn block" id="save">Αποθήκευση</button>`);
  const readA = bindI18n(el);
  $('#save', el).onclick = async () => {
    try {
      await api('/api/admin/settings', { method: 'PUT', body: {
        announcement: { active: $('#aOn', el).checked, text: readA().text || {}, itemId: Number($('#aItem', el).value) || null },
        happyHour: { enabled: $('#hOn', el).checked, ...readWindow($('#hh', el)) },
      } });
      close(); toast('Αποθηκεύτηκε', 'ok'); render();
    } catch (e) { toast(e.message, 'err'); }
  };
}

function editCategory(c) {
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${c ? 'Επεξεργασία κατηγορίας' : 'Νέα κατηγορία'}</h2><button class="icon-btn" data-close>${icon('x')}</button></div>
    ${i18nEditor([{ key: 'name', label: 'Όνομα', max: 80 }], { name: c?.name })}
    <label class="switch"><input type="checkbox" id="active" ${c?.active === false ? '' : 'checked'}> Εμφανίζεται στο μενού</label>
    <label class="field"><span>Πόστο που ετοιμάζει αυτά τα πιάτα</span><select class="input" id="station">
      ${menu.stations.map((st) => `<option value="${esc(st.id)}" ${(c?.station || 'kitchen') === st.id ? 'selected' : ''}>${esc(st.name)}</option>`).join('')}
    </select></label>
    <div class="field"><span class="lbl">Ώρες που εμφανίζεται</span>
      <p class="muted small" style="margin:0 0 .4rem">Π.χ. «Πρωινό» 07:00–11:00, «Room service» 12:00–23:00. Κενό = πάντα.</p>
      ${windowEditor('sched', c?.schedule)}</div>
    ${menu.zones.length ? `<div class="field"><span class="lbl">Εμφανίζεται μόνο στις ζώνες</span>
      <div class="checks">${menu.zones.map((z) => `<label><input type="checkbox" data-zone="${esc(z)}" ${(c?.zones || []).includes(z) ? 'checked' : ''}>${esc(z)}</label>`).join('')}</div>
      <p class="muted small">Καμία επιλογή = σε όλες. Π.χ. το μενού «Pool bar» μόνο στη ζώνη «Πισίνα».</p></div>` : ''}
    <div class="row">
      ${c ? `<button class="btn danger" id="del">Διαγραφή</button>` : ''}
      <button class="btn" id="save">Αποθήκευση</button>
    </div>`);
  const read = bindI18n(el);
  $('#save', el).onclick = async () => {
    const body = { ...read(), icon: c?.icon || '', active: $('#active', el).checked, station: $('#station', el).value,
      schedule: readWindow($('#sched', el)), zones: $$('[data-zone]', el).filter((x) => x.checked).map((x) => x.dataset.zone) };
    try {
      await api(c ? `/api/admin/categories/${c.id}` : '/api/admin/categories', { method: c ? 'PUT' : 'POST', body });
      close(); toast('Αποθηκεύτηκε', 'ok'); renderMenu();
    } catch (e) { toast(e.message, 'err'); }
  };
  $('#del', el)?.addEventListener('click', async () => {
    if (!confirm('Διαγραφή κατηγορίας και όλων των πιάτων της;')) return;
    await api(`/api/admin/categories/${c.id}`, { method: 'DELETE' });
    close(); toast('Διαγράφηκε', 'ok'); renderMenu();
  });
}

function editItem(item, categoryId) {
  const i = item || { category_id: categoryId, name: {}, description: {}, allergens: [], tags: [], emoji: '', image_url: '', price_cents: 0, available: true };
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${item ? 'Επεξεργασία πιάτου' : 'Νέο πιάτο'}</h2><button class="icon-btn" data-close>${icon('x')}</button></div>
    <div id="photo"></div>
    ${i18nEditor([{ key: 'name', label: 'Όνομα', max: 100 }, { key: 'description', label: 'Περιγραφή', textarea: true, max: 400 }], i)}
    <div class="two">
      <label class="field"><span>Τιμή (${CUR()})</span><input class="input" id="price" type="number" step="0.10" min="0" value="${(i.price_cents / 100).toFixed(2)}"></label>
      <label class="field"><span>Κατηγορία</span><select class="input" id="cat">
        ${menu.categories.map((c) => `<option value="${c.id}" ${c.id === i.category_id ? 'selected' : ''}>${esc(itemName(c.name))}</option>`).join('')}
      </select></label>
    </div>
    <div class="two">
      <label class="field"><span>Τιμή happy hour (${CUR()})</span><input class="input" id="happy" type="number" step="0.10" min="0" placeholder="—"
        value="${i.happy_price_cents != null ? (i.happy_price_cents / 100).toFixed(2) : ''}"></label>
      <label class="field"><span>Απόθεμα (μερίδες)</span><input class="input" id="stock" type="number" min="0" step="1" placeholder="Χωρίς όριο"
        value="${i.stock != null ? i.stock : ''}"></label>
      <label class="field"><span>Χρόνος προετοιμασίας (λεπτά)</span><input class="input" id="prep" type="number" min="0" max="240" value="${i.prep_minutes || ''}" placeholder="π.χ. 15"></label>
      <label class="switch" style="align-self:end"><input type="checkbox" id="premium" ${i.premium ? 'checked' : ''}> Χρεώνεται και στο all-inclusive</label>
    </div>
    <p class="muted small" style="margin-top:-.3rem">Το απόθεμα μειώνεται με κάθε παραγγελία· στο 0 το πιάτο γίνεται αυτόματα «εξαντλημένο».</p>
    <div class="field"><span class="lbl">Επιλογές και έξτρα</span>
      <p class="muted small" style="margin:0 0 .5rem">Π.χ. «Ψήσιμο: Μέτριο / Καλοψημένο» (υποχρεωτική, μία επιλογή) ή «Έξτρα: Φέτα +${euro(150)}» (προαιρετική, πολλές).
        Συμπληρώστε ελληνικά και αγγλικά· οι υπόλοιπες γλώσσες δείχνουν τα αγγλικά.</p>
      <div id="optGroups"></div>
      <button type="button" class="btn secondary sm" id="addGroup">Προσθήκη ομάδας επιλογών</button>
    </div>
    <label class="field"><span>Χαρακτηρισμοί</span><div class="checks">
      ${menu.tags.map((tg) => `<label><input type="checkbox" data-tag="${tg}" ${i.tags.includes(tg) ? 'checked' : ''}>${TAG_LABELS[tg] || tg}</label>`).join('')}
    </div></label>
    <label class="field"><span>Αλλεργιογόνα<span data-gr-only> · υποχρεωτική ενημέρωση (Κανονισμός ΕΕ 1169/2011)</span></span><div class="checks">
      ${menu.allergens.map((a) => `<label><input type="checkbox" data-al="${a}" ${i.allergens.includes(a) ? 'checked' : ''}>${esc(STRINGS[L10N.market === 'us' ? 'en' : 'el'][`allergen_${a}`])}</label>`).join('')}
    </div></label>
    <label class="switch"><input type="checkbox" id="avail" ${i.available ? 'checked' : ''}> Διαθέσιμο τώρα</label>
    <div class="row">
      ${item ? `<button class="btn danger" id="del">Διαγραφή</button>` : ''}
      <button class="btn" id="save">Αποθήκευση</button>
    </div>`);
  const read = bindI18n(el);
  const photo = photoField(el, '#photo', i.image_url, { wide: true });
  const readOptions = optionsEditor($('#optGroups', el), $('#addGroup', el), i.options || []);
  $('#save', el).onclick = async () => {
    const body = {
      ...read(),
      options: readOptions(),
      price: $('#price', el).value,
      categoryId: Number($('#cat', el).value),
      emoji: i.emoji || '',
      imageUrl: photo(),
      tags: $$('[data-tag]', el).filter((c) => c.checked).map((c) => c.dataset.tag),
      allergens: $$('[data-al]', el).filter((c) => c.checked).map((c) => c.dataset.al),
      available: $('#avail', el).checked,
      happyPrice: $('#happy', el).value, stock: $('#stock', el).value, prepMinutes: $('#prep', el).value, premium: $('#premium', el).checked,
    };
    try {
      await api(item ? `/api/admin/items/${item.id}` : '/api/admin/items', { method: item ? 'PUT' : 'POST', body });
      close(); toast('Αποθηκεύτηκε', 'ok'); renderMenu();
    } catch (err) { toast(err.message, 'err'); }
  };
  $('#del', el)?.addEventListener('click', async () => {
    if (!confirm('Διαγραφή πιάτου;')) return;
    await api(`/api/admin/items/${item.id}`, { method: 'DELETE' });
    close(); toast('Διαγράφηκε', 'ok'); renderMenu();
  });
}

// Editor for option groups. Greek + English are edited here; other translations are kept as they were.
function optionsEditor(box, addBtn, initial) {
  const groups = initial.map((g) => ({ ...g, choices: g.choices.map((c) => ({ ...c })) }));
  const nameInputs = (obj, cls) => `
    <input class="input ${cls}" data-l="el" placeholder="Ελληνικά" value="${esc(obj?.el || '')}">
    <input class="input ${cls}" data-l="en" placeholder="English" value="${esc(obj?.en || '')}">`;
  const collect = () => {
    $$('.og', box).forEach((gEl, gi) => {
      const g = groups[gi];
      g.name = { ...g.name, el: $('.gname[data-l="el"]', gEl).value.trim(), en: $('.gname[data-l="en"]', gEl).value.trim() };
      g.required = $('.greq', gEl).checked;
      g.multi = $('.gmulti', gEl).checked;
      $$('.oc', gEl).forEach((cEl, ci) => {
        const c = g.choices[ci];
        c.name = { ...c.name, el: $('.cname[data-l="el"]', cEl).value.trim(), en: $('.cname[data-l="en"]', cEl).value.trim() };
        c.price_cents = Math.round(Number($('.cprice', cEl).value || 0) * 100);
      });
    });
  };
  const draw = () => {
    box.innerHTML = groups.map((g, gi) => `
      <div class="og" data-g="${gi}">
        <div class="og-head">${nameInputs(g.name, 'gname')}
          <button type="button" class="mini" data-rmg="${gi}" title="Διαγραφή ομάδας">${icon('trash', 15)}</button></div>
        <div class="og-flags">
          <label><input type="checkbox" class="greq" ${g.required ? 'checked' : ''}> Υποχρεωτική</label>
          <label><input type="checkbox" class="gmulti" ${g.multi ? 'checked' : ''}> Πολλές επιλογές</label>
        </div>
        ${g.choices.map((c, ci) => `<div class="oc">${nameInputs(c.name, 'cname')}
          <input class="input cprice" type="number" step="0.10" min="0" placeholder="+${CUR()}" value="${c.price_cents ? (c.price_cents / 100).toFixed(2) : ''}">
          <button type="button" class="mini" data-rmc="${gi}:${ci}" title="Διαγραφή">${icon('x', 14)}</button></div>`).join('')}
        <button type="button" class="btn ghost sm" data-addc="${gi}">+ Επιλογή</button>
      </div>`).join('');
    $$('[data-rmg]', box).forEach((b) => b.onclick = () => { collect(); groups.splice(Number(b.dataset.rmg), 1); draw(); });
    $$('[data-rmc]', box).forEach((b) => b.onclick = () => {
      collect(); const [gi, ci] = b.dataset.rmc.split(':').map(Number); groups[gi].choices.splice(ci, 1); draw();
    });
    $$('[data-addc]', box).forEach((b) => b.onclick = () => {
      collect(); groups[Number(b.dataset.addc)].choices.push({ name: {}, price_cents: 0 }); draw();
    });
  };
  addBtn.onclick = () => { collect(); groups.push({ name: {}, required: false, multi: false, choices: [{ name: {}, price_cents: 0 }, { name: {}, price_cents: 0 }] }); draw(); };
  draw();
  return () => {
    collect();
    return groups.map((g) => ({ ...g, choices: g.choices.map((c) => ({ name: c.name, price: c.price_cents / 100 })) }));
  };
}

// ---------------------------------------------------------------------------
// Spots (tables / rooms / sunbeds) & QR
// ---------------------------------------------------------------------------
const kindOptions = (sel) => Object.entries(KIND).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v.one}</option>`).join('');

async function renderTables() {
  const tables = await api('/api/admin/tables');
  const take = settings.takeaway || {};
  $('#app').innerHTML = `
    <div class="panel menu-link">
      <img class="qr-img big" src="/api/admin/menu-qr.svg" alt="QR">
      <div class="grow">
        <h3 style="margin-top:0">Μενού χωρίς τραπέζι · Παραλαβή (takeaway)</h3>
        <p class="muted small" style="margin-top:0">Ένας σύνδεσμος και ένα QR για Instagram, Google Maps, το site σας και την είσοδο.
          Με ενεργή την παραλαβή, οι πελάτες παραγγέλνουν από εκεί, διαλέγουν ώρα και περνούν να την πάρουν.</p>
        <div class="copy-row"><input class="input" id="tMenuUrl" readonly value="${esc(settings.menuUrl)}">
          <button class="btn secondary sm" id="tCopyMenu" type="button">Αντιγραφή</button>
          <a class="btn secondary sm" href="${esc(settings.menuUrl)}" target="_blank" rel="noopener">Άνοιγμα</a></div>
        <label class="switch" style="margin:.7rem 0"><input type="checkbox" id="tTake" ${take.enabled ? 'checked' : ''}>
          <span><b>Παραγγελίες για παραλαβή</b><br><span class="muted small">Έτοιμες τουλάχιστον ${esc(take.minMinutes || 20)}′ μετά την παραγγελία
            (αλλάζει στις Ρυθμίσεις). Εμφανίζονται στον σερβιτόρο και στην κουζίνα όπως οι παραγγελίες των τραπεζιών.</span></span></label>
        <div class="toolbar" style="margin:0">
          <a class="btn success sm" href="/staff/qr?menu=1" target="_blank">Εκτύπωση αφίσας με QR</a>
          <a class="btn secondary sm" href="/api/admin/menu-qr.png" download>PNG για τυπογραφείο</a>
        </div>
      </div>
    </div>
    <div class="panel">
      <h3>Νέες θέσεις</h3>
      <p class="muted small" style="margin-top:0">Κάθε θέση έχει δικό της QR. Χρησιμοποιήστε «Δωμάτιο» για room service ξενοδοχείου και «Ξαπλώστρα» για πισίνα ή παραλία.</p>
      <div class="toolbar">
        <select class="input" id="newKind" style="max-width:170px">${kindOptions('table')}</select>
        <input class="input" id="newLabel" placeholder="Όνομα ή αριθμός (π.χ. 13, 204, Βεράντα 2)" style="flex:2;min-width:200px">
        <button class="btn" id="addOne">Προσθήκη</button>
        <button class="btn secondary" id="addMany">Πολλές μαζί</button>
        <a class="btn success" href="/staff/qr" target="_blank">Εκτύπωση όλων των QR</a>
      </div>
      ${location.hostname === 'localhost' || location.hostname === '127.0.0.1' ? `<div class="note-box">
        Η διαχείριση είναι ανοιχτή από <b>localhost</b>, οπότε τα QR δείχνουν σε localhost και δεν ανοίγουν από κινητό.
        Ορίστε «Δημόσια διεύθυνση» στις Ρυθμίσεις ή ανοίξτε τη σελίδα με τη διεύθυνση IP του υπολογιστή.</div>` : ''}
    </div>
    <div class="toolbar bulk">
      <label class="check-all"><input type="checkbox" id="all"> Επιλογή όλων</label>
      <span class="muted small" id="selCount"></span>
      <button class="btn secondary sm" id="bulkZone">Ζώνη…</button>
      <button class="btn secondary sm" id="bulkAi">All-inclusive…</button>
    </div>
    <div class="cat-block">
      ${tables.map((t) => `<div class="list-item rich wide-lead ${t.active ? '' : 'off'}">
        <input type="checkbox" class="sel" value="${t.id}">
        <img class="qr-img" src="/api/admin/tables/${t.id}/qr.svg?v=${esc(t.token)}" alt="QR">
        <div class="grow"><b>${esc((KIND[t.kind] || KIND.table).one)} ${esc(t.label)}</b>
          ${t.zone ? `<span class="badge gray">${esc(t.zone)}</span>` : ''}${t.all_inclusive ? '<span class="badge amber">All-inclusive</span>' : ''}
          <a class="small url-line" href="${esc(t.url)}" target="_blank">${esc(t.url.replace(/^https?:\/\//, ''))}</a></div>
        <label class="toggle lead2" title="Ενεργή"><input type="checkbox" data-active="${t.id}" ${t.active ? 'checked' : ''}><span></span></label>
        <a class="btn secondary sm" href="/staff/qr?ids=${t.id}" target="_blank" title="Εκτύπωση μόνο αυτού του QR">Εκτύπωση</a>
        <a class="btn secondary sm" href="/api/admin/tables/${t.id}/qr.png?ecl=H" download title="Λήψη εικόνας PNG για τυπογραφείο">PNG</a>
        <button class="mini" data-rename="${t.id}" title="Επεξεργασία">${icon('edit', 15)}</button>
        <button class="mini" data-regen="${t.id}" title="Νέο QR (το παλιό σταματά να λειτουργεί)">${icon('refresh', 15)}</button>
        <button class="mini" data-del="${t.id}" title="Διαγραφή">${icon('trash', 15)}</button>
      </div>`).join('') || '<div class="list-item muted">Δεν υπάρχουν θέσεις.</div>'}
    </div>`;
  const byId = (id) => tables.find((t) => t.id === Number(id));
  const reload = () => renderTables();
  $('#tCopyMenu').onclick = async () => {
    try { await navigator.clipboard.writeText(settings.menuUrl); toast('Ο σύνδεσμος αντιγράφηκε', 'ok'); } catch { $('#tMenuUrl').select(); }
  };
  $('#tTake').onchange = async (e) => {
    const next = { enabled: e.target.checked, minMinutes: take.minMinutes || 20 };
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { takeaway: next } });
      settings.takeaway = next;
      toast(next.enabled ? 'Η παραλαβή ενεργοποιήθηκε' : 'Η παραλαβή απενεργοποιήθηκε', 'ok');
    } catch (err) { e.target.checked = !next.enabled; toast(err.message, 'err'); }
  };
  $('#addOne').onclick = async () => {
    const label = $('#newLabel').value.trim();
    if (!label) return toast('Γράψτε όνομα ή αριθμό', 'err');
    await api('/api/admin/tables', { method: 'POST', body: { label, kind: $('#newKind').value } }); reload();
  };
  $('#addMany').onclick = async () => {
    const n = Number(prompt('Πόσες θέσεις να προστεθούν; Αριθμούνται αυτόματα.', '5'));
    if (n > 0) { await api('/api/admin/tables', { method: 'POST', body: { count: n, kind: $('#newKind').value } }); reload(); }
  };
  $$('[data-active]').forEach((c) => c.onchange = async () => {
    const t = byId(c.dataset.active);
    await api(`/api/admin/tables/${t.id}`, { method: 'PUT', body: { label: t.label, kind: t.kind, active: c.checked, zone: t.zone, allInclusive: t.all_inclusive } }); reload();
  });
  $$('[data-rename]').forEach((b) => b.onclick = () => {
    const t = byId(b.dataset.rename);
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>Επεξεργασία θέσης</h2><button class="icon-btn" data-close>${icon('x')}</button></div>
      <div class="two">
        <label class="field"><span>Τύπος</span><select class="input" id="k">${kindOptions(t.kind)}</select></label>
        <label class="field"><span>Όνομα ή αριθμός</span><input class="input" id="l" maxlength="20" value="${esc(t.label)}"></label>
        <label class="field"><span>Ζώνη (π.χ. Βεράντα, Πισίνα, Παραλία)</span><input class="input" id="z" maxlength="30" list="zonesList" value="${esc(t.zone)}"></label>
        <label class="switch" style="align-self:end"><input type="checkbox" id="ai" ${t.all_inclusive ? 'checked' : ''}> All-inclusive</label>
      </div>
      <datalist id="zonesList">${[...new Set(tables.map((x) => x.zone).filter(Boolean))].map((z) => `<option value="${esc(z)}">`).join('')}</datalist>
      <button class="btn block" id="s">Αποθήκευση</button>`);
    $('#s', el).onclick = async () => {
      try {
        await api(`/api/admin/tables/${t.id}`, { method: 'PUT', body: { label: $('#l', el).value, kind: $('#k', el).value, active: t.active,
          zone: $('#z', el).value, allInclusive: $('#ai', el).checked } });
        close(); reload();
      } catch (e) { toast(e.message, 'err'); }
    };
  });
  const selected = () => $$('.sel').filter((c) => c.checked).map((c) => Number(c.value));
  const count = () => { const n = selected().length; $('#selCount').textContent = n ? `${n} επιλεγμένες` : ''; };
  $$('.sel').forEach((c) => c.onchange = count);
  $('#all').onchange = (e) => { $$('.sel').forEach((c) => { c.checked = e.target.checked; }); count(); };
  const bulk = async (body) => {
    const ids = selected();
    if (!ids.length) return toast('Επιλέξτε θέσεις', 'err');
    await api('/api/admin/tables/bulk', { method: 'POST', body: { ids, ...body } }); reload();
  };
  $('#bulkZone').onclick = () => { const z = prompt('Ζώνη για τις επιλεγμένες θέσεις (κενό = καμία):', ''); if (z !== null) bulk({ zone: z }); };
  $('#bulkAi').onclick = () => { const yes = confirm('All-inclusive για τις επιλεγμένες θέσεις; (Άκυρο = απενεργοποίηση)'); bulk({ allInclusive: yes }); };
  $$('[data-regen]').forEach((b) => b.onclick = async () => {
    if (!confirm('Δημιουργία νέου QR; Το παλιό αυτοκόλλητο θα σταματήσει να λειτουργεί.')) return;
    await api(`/api/admin/tables/${b.dataset.regen}/regenerate`, { method: 'POST' }); reload();
  });
  $$('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm('Διαγραφή θέσης και του ιστορικού της;')) return;
    await api(`/api/admin/tables/${b.dataset.del}`, { method: 'DELETE' }); reload();
  });
}

// ---------------------------------------------------------------------------
// Venue
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Look of the guest menu: logo, cover, colours, fonts, with a live preview
// ---------------------------------------------------------------------------
const FONT_LABELS = { modern: 'Σύγχρονη', classic: 'Κλασική (τίτλοι serif)', elegant: 'Κομψή', rounded: 'Στρογγυλή', traditional: 'Παραδοσιακή' };
const CORNER_LABELS = { square: 'Ίσιες', soft: 'Απαλές', round: 'Στρογγυλές' };
const BRAND_SWATCHES = ['#1f3a5f', '#1a1a1a', '#0f5e4a', '#7a2e2e', '#8a5a14', '#2b4c8c', '#5b3a73', '#b0452d'];

function renderLook() {
  const r = settings.restaurant;
  const theme = { background: '#ffffff', text: '', category: '', font: 'modern', corners: 'soft', ...(settings.theme || {}) };
  let brand = settings.brandColor || '#1f3a5f';
  const colorField = (id, label, value, hint) => `<label class="field color-field"><span>${label}</span>
    <div class="color-row"><input type="color" id="${id}" value="${esc(value || '#000000')}">
      ${hint ? `<button type="button" class="btn ghost sm" data-clear="${id}">${hint}</button>` : ''}</div></label>`;
  $('#app').innerHTML = `<div class="look">
    <div class="panel">
      <h3>Έτοιμα θέματα</h3>
      <div class="presets">${THEME_PRESETS.map((p, i) => `<button type="button" class="preset" data-preset="${i}" style="background:${p.background};color:${p.text}">
        <span class="sw" style="background:${p.category || p.text}"></span>${esc(p.name)}</button>`).join('')}</div>

      <h3>Χρώματα</h3>
      <div class="two">
        <label class="field color-field"><span>Κύριο χρώμα (κουμπιά, καλάθι)</span>
          <div class="color-row"><input type="color" id="brand" value="${esc(brand)}">
          <div class="swatches">${BRAND_SWATCHES.map((c) => `<button type="button" data-sw="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div></div></label>
        ${colorField('bg', 'Φόντο', theme.background)}
        ${colorField('text', 'Κείμενο', theme.text || '#1a1a1a', 'Αυτόματο')}
        ${colorField('cat', 'Τίτλοι κατηγοριών', theme.category || theme.text || '#1a1a1a', 'Ίδιο με το κείμενο')}
      </div>

      <h3>Γραμματοσειρά</h3>
      <div class="font-pick">${Object.entries(FONT_LABELS).map(([k, l]) => `<label class="font-opt"><input type="radio" name="font" value="${k}" ${theme.font === k ? 'checked' : ''}>
        <span class="f-${k}">Μουσακάς</span><small>${l}</small></label>`).join('')}</div>

      <h3>Γωνίες</h3>
      <div class="seg">${Object.entries(CORNER_LABELS).map(([k, l]) => `<button type="button" data-corners="${k}" class="${theme.corners === k ? 'active' : ''}">${l}</button>`).join('')}</div>

      <h3>Λογότυπο</h3>
      <p class="muted small" style="margin-top:0">Στην κορυφή του μενού, στις κάρτες QR και στην καρτέλα του browser. Ιδανικά τετράγωνο PNG με διάφανο φόντο.</p>
      <div id="logo"></div>
      <h3>Φωτογραφία εξωφύλλου</h3>
      <p class="muted small" style="margin-top:0">Οριζόντια φωτογραφία του χώρου, της θέας ή ενός πιάτου.</p>
      <div id="cover"></div>
      ${shareSection()}
      <div style="margin-top:1.2rem"><button class="btn" id="save">Αποθήκευση εμφάνισης</button></div>
    </div>
    <div class="look-preview"><div class="pv-label">Έτσι το βλέπουν οι πελάτες</div><div class="phone-pv" id="pv"></div></div>
  </div>`;

  const logo = photoField($('#app'), '#logo', r.logoUrl, { contain: true, onChange: () => setTimeout(draw) });
  const cover = photoField($('#app'), '#cover', r.coverUrl, { wide: true, onChange: () => setTimeout(draw) });
  const cleared = { text: !theme.text, cat: !theme.category };
  const share = bindShare(() => ({ name: r.name, logoUrl: logo?.() ?? r.logoUrl, coverUrl: cover?.() ?? r.coverUrl, brand }));

  function current() {
    return {
      background: $('#bg').value, text: cleared.text ? '' : $('#text').value, category: cleared.cat ? '' : $('#cat').value,
      font: $('[name=font]:checked')?.value || 'modern', corners: $('.seg [data-corners].active')?.dataset.corners || 'soft',
    };
  }
  function draw() {
    const pv = $('#pv');
    if (!pv) return;
    const t = current();
    const logoUrl = logo?.() ?? r.logoUrl;
    const coverUrl = cover?.() ?? r.coverUrl;
    pv.innerHTML = `
      ${coverUrl ? `<div class="pv-cover"><img src="${esc(coverUrl)}" alt="" onerror="this.remove()"></div>` : ''}
      <div class="pv-head">${logoUrl ? `<img class="pv-logo" src="${esc(logoUrl)}" alt="">` : ''}
        <div><h1>${esc(r.name)}</h1><p>Τραπέζι 4 · ${esc((L10N.market === 'us' ? r.hours?.en : r.hours?.el) || 'Κάθε μέρα 12:00 – 00:00')}</p></div></div>
      <div class="pv-service"><span>Σερβιτόρος</span><span>Λογαριασμός</span></div>
      <div class="pv-tabs"><b>Ορεκτικά</b><span>Κυρίως</span><span>Γλυκά</span></div>
      <h2>Ορεκτικά</h2>
      <div class="pv-dish"><div><b>Τζατζίκι</b><p>Στραγγιστό γιαούρτι, αγγούρι, σκόρδο</p><em>${euro(L10N.market === 'us' ? 900 : 450)}</em></div><span class="pv-add">+</span></div>
      <div class="pv-dish"><div><b>Φάβα Σαντορίνης</b><p>Με κάπαρη και κρεμμύδι</p><em>${euro(L10N.market === 'us' ? 1100 : 550)}</em></div><span class="pv-add">+</span></div>
      <div class="pv-cart"><span>2</span>Καλάθι<span>${euro(L10N.market === 'us' ? 2000 : 1000)}</span></div>`;
    applyTheme(t, pv);
    applyBrand(brand, pv);
    share?.redraw();
  }

  $$('[data-preset]').forEach((b) => b.onclick = () => {
    const p = THEME_PRESETS[Number(b.dataset.preset)];
    brand = p.brand; $('#brand').value = brand;
    $('#bg').value = p.background;
    $('#text').value = p.text; cleared.text = false;
    $('#cat').value = p.category || p.text; cleared.cat = !p.category;
    $(`[name=font][value=${p.font}]`).checked = true;
    $$('[data-corners]').forEach((x) => x.classList.toggle('active', x.dataset.corners === p.corners));
    draw();
  });
  $$('[data-sw]').forEach((b) => b.onclick = () => { brand = b.dataset.sw; $('#brand').value = brand; draw(); });
  $('#brand').oninput = (e) => { brand = e.target.value; draw(); };
  $('#text').oninput = () => { cleared.text = false; draw(); };
  $('#cat').oninput = () => { cleared.cat = false; draw(); };
  $('#bg').oninput = draw;
  $$('[data-clear]').forEach((b) => b.onclick = () => { cleared[b.dataset.clear] = true; draw(); });
  $$('[name=font]').forEach((x) => x.onchange = draw);
  $$('[data-corners]').forEach((b) => b.onclick = () => {
    $$('[data-corners]').forEach((x) => x.classList.toggle('active', x === b));
    draw();
  });
  draw();

  $('#save').onclick = async () => {
    try {
      await api('/api/admin/settings', { method: 'PUT', body: {
        brandColor: brand, theme: current(), restaurant: { ...settings.restaurant, logoUrl: logo(), coverUrl: cover() },
        share: await share.value(),
      } });
      toast('Η εμφάνιση αποθηκεύτηκε. Ανανεώστε το μενού στο κινητό για να τη δείτε.', 'ok');
      settings = await api('/api/admin/settings');
    } catch (err) { toast(err.message, 'err'); }
  };
}

// ---------------------------------------------------------------------------
// Help: requests to the Kalimenu team (help, menu set-up by us, suggestions, billing) and their answers.
// ---------------------------------------------------------------------------
const REQUEST_KINDS = [['help', 'Βοήθεια ή πρόβλημα'], ['setup', 'Στήσιμο του μενού από εμάς'], ['feature', 'Πρόταση'],
  ['billing', 'Συνδρομή και χρεώσεις'], ['other', 'Άλλο']];
const REQUEST_STATUS = { new: ['Στάλθηκε', 'amber'], open: ['Σε εξέλιξη', ''], done: ['Ολοκληρώθηκε', 'green'] };
async function renderHelp() {
  const [list, site] = await Promise.all([api('/api/admin/requests'), api('/api/site').catch(() => ({}))]);
  const co = site.company || {};
  const kindLabel = (k) => (REQUEST_KINDS.find(([x]) => x === k) || [k, k])[1];
  $('#app').innerHTML = `<div class="panel narrow">
      <h3>Στείλτε μας αίτημα</h3>
      <p class="muted small" style="margin-top:0">Για βοήθεια, για να περάσουμε εμείς το μενού σας, ή για ό,τι θα θέλατε να κάνει το Kalimenu.
        Απαντάμε συνήθως την ίδια μέρα, εδώ και με e-mail.</p>
      <label class="field"><span>Θέμα</span><select class="input" id="rqKind">${REQUEST_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="field"><span>Μήνυμα</span><textarea class="input" id="rqMsg" rows="5" maxlength="2000"></textarea></label>
      <label class="field"><span>Τηλέφωνο επικοινωνίας (προαιρετικό)</span><input class="input" id="rqContact" maxlength="120" value="${esc(settings.restaurant.phone || '')}"></label>
      <button class="btn" id="rqSend">Αποστολή</button>
      ${co.email || co.phone ? `<p class="muted small">Ή επικοινωνήστε μαζί μας απευθείας:
        ${co.email ? `<a href="mailto:${esc(co.email)}">${esc(co.email)}</a>` : ''}${co.email && co.phone ? ' · ' : ''}${co.phone ? `<a href="tel:${esc(co.phone.replace(/\s/g, ''))}">${esc(co.phone)}</a>` : ''}</p>` : ''}
    </div>
    <div class="panel narrow">
      <h3>Τα αιτήματά σας</h3>
      ${list.length ? list.map((r) => `<div class="request">
        <div class="rq-head"><b>${esc(kindLabel(r.kind))}</b><span class="badge ${REQUEST_STATUS[r.status]?.[1] || ''}">${REQUEST_STATUS[r.status]?.[0] || r.status}</span>
          <span class="muted small">${new Date(r.createdAt).toLocaleDateString(L10N.locale)}</span></div>
        <p class="rq-msg">${esc(r.message)}</p>
        ${r.reply ? `<div class="rq-reply"><span class="muted small">Απάντηση Kalimenu</span><p>${esc(r.reply)}</p></div>` : ''}
      </div>`).join('') : '<p class="muted">Δεν έχετε στείλει αιτήματα.</p>'}
    </div>`;
  $('#rqSend').onclick = async () => {
    try {
      await api('/api/admin/requests', { method: 'POST', body: { kind: $('#rqKind').value, message: $('#rqMsg').value, contact: $('#rqContact').value } });
      toast('Το αίτημα στάλθηκε. Θα σας απαντήσουμε σύντομα.', 'ok');
      renderHelp();
    } catch (err) { toast(err.message, 'err'); }
  };
}

// ---------------------------------------------------------------------------
// How the menu link looks when it is shared (WhatsApp, Viber, Messenger, Instagram, Facebook): a picture made from
// the cover, logo and name (or the owner's own), a title and a short text, with a preview of the card.
// ---------------------------------------------------------------------------
const SHARE_SUB = { gr: 'Μενού & παραγγελία από το κινητό', us: 'Menu & ordering from your phone' };
const shareHost = () => { try { return new URL(settings.menuUrl).host; } catch { return ''; } };
const shareDefaults = (r) => ({
  title: `${r.name} · ${L10N.market === 'us' ? 'Menu' : 'Μενού'}`,
  description: [(L10N.market === 'us' ? r.description?.en : r.description?.el) || '', r.address || ''].filter(Boolean).join(' · ').slice(0, 220),
});
const shareKey = ({ name, logoUrl, coverUrl, brand }) => [name, logoUrl, coverUrl, brand, shareHost()].join('|');

const loadImg = (src) => new Promise((resolve) => {
  if (!src) return resolve(null);
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});
// Draws the picture of shared links (1200×630) on a canvas: the cover darkened on the left, the logo, the name.
async function shareCanvas({ name, logoUrl, coverUrl, brand }) {
  const W = 1200; const H = 630;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const sub = SHARE_SUB[L10N.market === 'us' ? 'us' : 'gr'];
  await Promise.all([`800 80px Manrope`, `600 34px Manrope`, `700 28px Manrope`].map((f) => document.fonts?.load(f, `${name} ${sub}`).catch(() => {})));
  const [cover, logo] = await Promise.all([loadImg(coverUrl), loadImg(logoUrl)]);
  g.fillStyle = brand || '#1f3a5f';
  g.fillRect(0, 0, W, H);
  if (cover) {
    const k = Math.max(W / cover.width, H / cover.height);
    g.drawImage(cover, (W - cover.width * k) / 2, (H - cover.height * k) / 2, cover.width * k, cover.height * k);
    const shade = g.createLinearGradient(0, 0, W, 0);
    shade.addColorStop(0, 'rgba(8,16,26,.82)'); shade.addColorStop(.6, 'rgba(8,16,26,.45)'); shade.addColorStop(1, 'rgba(8,16,26,.1)');
    g.fillStyle = shade; g.fillRect(0, 0, W, H);
    const low = g.createLinearGradient(0, H * .4, 0, H);
    low.addColorStop(0, 'rgba(8,16,26,0)'); low.addColorStop(1, 'rgba(8,16,26,.55)');
    g.fillStyle = low; g.fillRect(0, 0, W, H);
  } else {
    const glow = g.createRadialGradient(W * .85, -60, 40, W * .85, -60, 700);
    glow.addColorStop(0, 'rgba(255,255,255,.22)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
  }
  const round = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  if (logo) {
    round(72, 72, 156, 156, 34); g.fillStyle = '#fff'; g.fill();
    g.save(); round(80, 80, 140, 140, 28); g.clip();
    const k = Math.min(140 / logo.width, 140 / logo.height);
    g.drawImage(logo, 80 + (140 - logo.width * k) / 2, 80 + (140 - logo.height * k) / 2, logo.width * k, logo.height * k);
    g.restore();
  }
  // The name, as large as fits on at most two lines.
  g.fillStyle = '#fff';
  g.textBaseline = 'alphabetic';
  let size = 92; let lines = [name];
  for (; size >= 48; size -= 4) {
    g.font = `800 ${size}px Manrope, sans-serif`;
    lines = [];
    let line = '';
    for (const word of String(name).split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (g.measureText(next).width > W - 144 && line) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
    if (lines.length <= 2 && lines.every((l) => g.measureText(l).width <= W - 144)) break;
  }
  const lh = size * 1.06;
  const bottom = 448;
  lines.slice(0, 2).forEach((l, i, all) => g.fillText(l, 72, bottom - (all.length - 1 - i) * lh));
  g.font = '600 34px Manrope, sans-serif';
  g.fillStyle = 'rgba(255,255,255,.88)';
  g.fillText(sub, 72, bottom + 58);
  g.font = '700 28px Manrope, sans-serif';
  g.fillStyle = 'rgba(255,255,255,.7)';
  g.fillText(shareHost(), 72, H - 58);
  return c;
}

function shareSection() {
  const sh = settings.share || {};
  const d = shareDefaults(settings.restaurant);
  return `<h3>Όταν στέλνετε τον σύνδεσμο του μενού</h3>
    <p class="muted small" style="margin-top:0">Η εικόνα, ο τίτλος και το κείμενο που βλέπουν στο WhatsApp, Viber, Messenger, Instagram και Facebook.</p>
    <div class="seg" id="shareMode"><button type="button" data-mode="auto" class="${sh.auto === false ? '' : 'active'}">Αυτόματη εικόνα</button>
      <button type="button" data-mode="own" class="${sh.auto === false ? 'active' : ''}">Δική μου εικόνα</button></div>
    <div id="shareOwn" ${sh.auto === false ? '' : 'hidden'}></div>
    <p class="muted small" id="shareAutoHint" ${sh.auto === false ? 'hidden' : ''}>Φτιάχνεται από το εξώφυλλο, το λογότυπο και το όνομα του καταστήματος.</p>
    <label class="field"><span>Τίτλος</span><input class="input" id="shareTitle" maxlength="90" value="${esc(sh.title || '')}" placeholder="${esc(d.title)}"></label>
    <label class="field"><span>Κείμενο</span><textarea class="input" id="shareDesc" maxlength="220" rows="2" placeholder="${esc(d.description || 'Σύντομη περιγραφή')}">${esc(sh.description || '')}</textarea></label>
    <div class="share-card" id="shareCard"></div>
    <p class="muted small">Οι εφαρμογές θυμούνται την προεπισκόπηση για μέρες. Μετά από αλλαγή, πατήστε «Scrape Again» στο
      <a href="https://developers.facebook.com/tools/debug/?q=${encodeURIComponent(settings.menuUrl || '')}" target="_blank" rel="noopener">εργαλείο του Facebook</a>,
      που ανανεώνει και το Instagram και το Messenger.</p>`;
}

// Wires the share settings of the Look tab. `look()` gives the current name, logo, cover and brand colour.
function bindShare(look) {
  const sh = settings.share || {};
  const own = photoField($('#app'), '#shareOwn', sh.auto === false ? sh.imageUrl : '', { wide: true, onChange: () => setTimeout(redraw) });
  let mode = sh.auto === false ? 'own' : 'auto';
  let timer;
  $$('#shareMode [data-mode]').forEach((b) => b.onclick = () => {
    mode = b.dataset.mode;
    $$('#shareMode [data-mode]').forEach((x) => x.classList.toggle('active', x === b));
    $('#shareOwn').hidden = mode !== 'own';
    $('#shareAutoHint').hidden = mode !== 'auto';
    redraw();
  });
  ['#shareTitle', '#shareDesc'].forEach((id) => $(id).addEventListener('input', () => redraw()));
  async function redraw() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const card = $('#shareCard');
      if (!card) return;
      const d = shareDefaults({ ...settings.restaurant, name: look().name });
      let img = mode === 'own' ? own() : '';
      if (mode === 'auto') { try { img = (await shareCanvas(look())).toDataURL('image/jpeg', .8); } catch { img = look().coverUrl || ''; } }
      card.innerHTML = `${img ? `<img src="${esc(img)}" alt="">` : ''}<div class="sc-text"><small>${esc(shareHost())}</small>
        <b>${esc($('#shareTitle').value.trim() || d.title)}</b><span>${esc($('#shareDesc').value.trim() || d.description)}</span></div>`;
    }, 250);
  }
  return {
    redraw,
    // What is saved: in automatic mode the picture is made again when the cover, logo, name or colour changed.
    async value() {
      const out = { title: $('#shareTitle').value.trim(), description: $('#shareDesc').value.trim(), auto: mode === 'auto', imageUrl: '', autoKey: '' };
      if (mode === 'own') { out.imageUrl = own(); return out; }
      out.autoKey = shareKey(look());
      if (sh.auto !== false && sh.imageUrl && sh.autoKey === out.autoKey) { out.imageUrl = sh.imageUrl; return out; }
      try {
        const dataUrl = (await shareCanvas(look())).toDataURL('image/jpeg', .88);
        out.imageUrl = (await api('/api/admin/upload', { method: 'POST', body: { dataUrl } })).url;
      } catch { out.autoKey = ''; /* the cover is used until the picture can be made */ }
      return out;
    },
  };
}

// After the name changes in the Store tab, the automatic picture of shared links is made again.
async function refreshShareImage() {
  const sh = settings.share || {};
  if (sh.auto === false) return;
  const r = settings.restaurant;
  const look = { name: r.name, logoUrl: r.logoUrl, coverUrl: r.coverUrl, brand: settings.brandColor || '#1f3a5f' };
  if (sh.imageUrl && sh.autoKey === shareKey(look)) return;
  try {
    const dataUrl = (await shareCanvas(look)).toDataURL('image/jpeg', .88);
    const { url } = await api('/api/admin/upload', { method: 'POST', body: { dataUrl } });
    await api('/api/admin/settings', { method: 'PUT', body: { share: { ...sh, auto: true, imageUrl: url, autoKey: shareKey(look) } } });
    settings = await api('/api/admin/settings');
  } catch { /* the cover is used until the picture can be made */ }
}

function renderStore() {
  const r = settings.restaurant;
  $('#app').innerHTML = `<div class="panel narrow" id="storePanel">
    <p class="muted small" style="margin-top:0">Λογότυπο, εξώφυλλο, χρώματα και γραμματοσειρά: καρτέλα <a href="?tab=look" data-go="look">Εμφάνιση</a>.</p>
    <h3>Στοιχεία</h3>
    <label class="field"><span>Όνομα καταστήματος</span><input class="input" id="name" maxlength="80" value="${esc(r.name)}"></label>
    ${i18nEditor([{ key: 'description', label: 'Σύντομη περιγραφή', textarea: true, max: 400 }, { key: 'hours', label: 'Ωράριο', max: 200 }], r)}
    <div class="two">
      <label class="field"><span>Διεύθυνση</span><input class="input" id="address" value="${esc(r.address)}"></label>
      <label class="field"><span>Σύνδεσμος Google Maps</span><input class="input" id="mapsUrl" value="${esc(r.mapsUrl)}"></label>
      <label class="field"><span>Τηλέφωνο</span><input class="input" id="phone" value="${esc(r.phone)}"></label>
      <label class="field"><span>Email</span><input class="input" id="email" value="${esc(r.email)}"></label>
      <label class="field"><span>Wi-Fi · όνομα δικτύου</span><input class="input" id="wifiName" value="${esc(r.wifiName)}"></label>
      <label class="field"><span>Wi-Fi · κωδικός</span><input class="input" id="wifiPassword" value="${esc(r.wifiPassword)}"></label>
      <label class="field"><span>Instagram (URL)</span><input class="input" id="instagram" value="${esc(r.instagram)}"></label>
      <label class="field"><span>Σύνδεσμος κριτικών (Google / TripAdvisor)</span><input class="input" id="reviewUrl" value="${esc(r.reviewUrl)}"></label>
      <label class="field"><span>Facebook (URL)</span><input class="input" id="facebook" value="${esc(r.facebook || '')}"></label>
      <label class="field"><span>TikTok (URL)</span><input class="input" id="tiktok" value="${esc(r.tiktok || '')}"></label>
      <label class="field"><span>Ιστοσελίδα</span><input class="input" id="website" value="${esc(r.website || '')}" placeholder="https://"></label>
      <label class="field"><span>Εξωτερικός σύνδεσμος κρατήσεων</span><input class="input" id="bookingUrl" value="${esc(r.bookingUrl || '')}" placeholder="https://">
        <small class="ar-hint">Χρησιμοποιείται μόνο όταν είναι απενεργοποιημένες οι κρατήσεις του Kalimenu (καρτέλα Κρατήσεις).</small></label>
      <label class="field"><span>Σύνδεσμος delivery (efood, Wolt, Box…)</span><input class="input" id="deliveryUrl" value="${esc(r.deliveryUrl || '')}" placeholder="https://"></label>
    </div>
    <h3>Στοιχεία απόδειξης</h3>
    <p class="muted small" style="margin-top:0">Τυπώνονται στην κεφαλίδα της απόδειξης λογαριασμού.</p>
    <div class="two">
      <label class="field"><span>Επωνυμία επιχείρησης</span><input class="input" id="legalName" value="${esc(r.legalName || '')}" placeholder="π.χ. Παπαδόπουλος Γ. & ΣΙΑ Ο.Ε."></label>
      <label class="field"><span>ΑΦΜ</span><input class="input" id="vatNumber" value="${esc(r.vatNumber || '')}" inputmode="numeric"></label>
      <label class="field" data-gr-only><span>ΔΟΥ</span><input class="input" id="taxOffice" value="${esc(r.taxOffice || '')}"></label>
      <label class="field"><span>Κείμενο στο τέλος της απόδειξης</span><input class="input" id="receiptFooter" value="${esc(r.receiptFooter || '')}" placeholder="π.χ. Σας περιμένουμε ξανά!"></label>
    </div>
    <div data-gr-only>
      <h3>Αγορανομικά στοιχεία μενού</h3>
      <p class="muted small" style="margin-top:0">Το μενού δείχνει αυτόματα ότι οι τιμές περιλαμβάνουν όλους τους φόρους και ότι ο πελάτης δεν υποχρεούται
        να πληρώσει χωρίς νόμιμη απόδειξη. Σημειώστε τα κατεψυγμένα πιάτα με την ετικέτα «Κατεψυγμένο» στο Μενού.</p>
      <label class="field" style="max-width:380px"><span>Αγορανομικός υπεύθυνος (ονοματεπώνυμο)</span><input class="input" id="responsible" maxlength="80" value="${esc(r.responsible || '')}"></label>
    </div>
    <button class="btn" id="save">Αποθήκευση</button>
  </div>
  ${welcomePanel()}`;
  const read = bindI18n($('#storePanel'));
  bindWelcome();
  $('#save').onclick = async () => {
    const fields = ['name', 'address', 'mapsUrl', 'phone', 'email', 'wifiName', 'wifiPassword', 'instagram', 'reviewUrl',
      'facebook', 'tiktok', 'website', 'bookingUrl', 'deliveryUrl',
      'legalName', 'vatNumber', 'taxOffice', 'receiptFooter', 'responsible'];
    const restaurant = { ...settings.restaurant, ...Object.fromEntries(fields.map((f) => [f, $(`#${f}`).value])), ...read() };
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { restaurant } });
      toast('Αποθηκεύτηκε', 'ok');
      settings = await api('/api/admin/settings');
      refreshShareImage(); // a new name goes on the picture of shared links too
    } catch (err) { toast(err.message, 'err'); }
  };
}

// The start screen guests see after scanning the QR: on/off, a welcome message, which buttons it shows, extra links.
const WELCOME_TILES = [['call', 'Κλήση σερβιτόρου'], ['bill', 'Λογαριασμός'], ['order', 'Η παραγγελία μου'], ['takeaway', 'Παραγγελία για πακέτο'],
  ['review', 'Αξιολόγηση'], ['wifi', 'Wi-Fi'], ['loyalty', 'Κάρτα πιστότητας'], ['directions', 'Οδηγίες στον χάρτη'], ['phone', 'Τηλέφωνο'],
  ['booking', 'Κράτηση'], ['delivery', 'Delivery'], ['website', 'Ιστοσελίδα'], ['social', 'Instagram, Facebook, TikTok'], ['info', 'Πληροφορίες']];
function welcomePanel() {
  const w = settings.welcome || {};
  const links = [...(w.links || []), {}, {}, {}, {}].slice(0, 4);
  return `<div class="panel narrow" id="welcomePanel">
    <h3>Αρχική οθόνη μετά το QR</h3>
    <p class="muted small" style="margin-top:0">Ο πελάτης βλέπει πρώτα μια σελίδα καλωσορίσματος: διαλέγει γλώσσα, ανοίγει το μενού ή πατά ένα από τα κουμπιά
      (σερβιτόρος, λογαριασμός, πακέτο, αξιολόγηση, Wi-Fi κ.ά.). Κάθε κουμπί εμφανίζεται μόνο όταν υπάρχει το αντίστοιχο στοιχείο.
      Η «Κράτηση» εμφανίζεται όταν δέχεστε κρατήσεις από το Kalimenu ή όταν έχετε βάλει εξωτερικό σύνδεσμο κρατήσεων.</p>
    <label class="switch"><input type="checkbox" id="wOn" ${w.enabled !== false ? 'checked' : ''}> Εμφάνιση αρχικής οθόνης πριν από το μενού</label>
    ${i18nEditor([{ key: 'message', label: 'Μήνυμα καλωσορίσματος (προαιρετικό)', textarea: true, max: 200 }], w)}
    <div class="lbl" style="font-weight:700;margin:.4rem 0 .4rem">Κουμπιά</div>
    <div class="checks">${WELCOME_TILES.map(([k, label]) => `<label><input type="checkbox" data-tile="${k}" ${(w.hide || []).includes(k) ? '' : 'checked'}> ${esc(label)}</label>`).join('')}</div>
    <div class="lbl" style="font-weight:700;margin:1rem 0 .4rem">Επιπλέον σύνδεσμοι</div>
    <p class="muted small" style="margin-top:0">Π.χ. «Εκδηλώσεις», «Μενού κρασιών (PDF)», «Δωροκάρτες». Έως 4.</p>
    ${links.map((l, i) => `<div class="two" data-link="${i}">
      <label class="field"><span>Τίτλος</span><input class="input" data-k="label" maxlength="40" value="${esc(l.label || '')}"></label>
      <label class="field"><span>Σύνδεσμος</span><input class="input" data-k="url" value="${esc(l.url || '')}" placeholder="https://"></label></div>`).join('')}
    <div style="display:flex;gap:.6rem;flex-wrap:wrap;align-items:center">
      <button class="btn" id="wSave">Αποθήκευση</button>
      <a class="btn secondary" href="${esc(settings.menuUrl || '#')}" target="_blank" rel="noopener">${icon('external', 16)} Προεπισκόπηση</a>
    </div>
  </div>`;
}
function bindWelcome() {
  const box = $('#welcomePanel');
  const read = bindI18n(box);
  $('#wSave').onclick = async () => {
    const welcome = {
      enabled: $('#wOn').checked,
      message: read().message || {},
      hide: $$('[data-tile]', box).filter((c) => !c.checked).map((c) => c.dataset.tile),
      links: $$('[data-link]', box).map((row) => ({ label: $('[data-k="label"]', row).value.trim(), url: $('[data-k="url"]', row).value.trim() }))
        .filter((l) => l.label && l.url),
    };
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { welcome } });
      settings.welcome = welcome;
      toast('Αποθηκεύτηκε', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  };
}

// ---------------------------------------------------------------------------
// The admin app on the owner's phone: added to the home screen from the browser, signed in for weeks, with
// notifications about what the owner chooses (Settings), and a hint on the dashboard until both are done.
// ---------------------------------------------------------------------------
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /Android/i.test(navigator.userAgent);
const DEFAULT_TOPICS = ['reservations', 'orders', 'reviews'];
const TOPIC_LABELS = { reservations: ['Κρατήσεις', 'νέες και ακυρώσεις'], orders: ['Παραγγελίες', 'για έγκριση και παραλαβή'],
  calls: ['Κλήσεις σερβιτόρου και λογαριασμού', ''], reviews: ['Αξιολογήσεις πελατών', ''] };
// The Share and "Add to Home Screen" symbols of Safari, as the owner sees them on the iPhone.
const SAFARI_SHARE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M12 3v12"/><path d="m7.5 7.5 4.5-4.5 4.5 4.5"/><path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8a1.5 1.5 0 0 0-1.5-1.5H16"/></svg>`;
const SAFARI_ADD = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8.5v7M8.5 12h7"/></svg>`;

function appPanel() {
  return `<div class="panel narrow pwa" id="appPanel">
    <h3>Εφαρμογή και ειδοποιήσεις</h3>
    <p class="muted small" style="margin-top:0">Η Διαχείριση στο κινητό σας σαν εφαρμογή: ανοίγει με ένα πάτημα και σας ειδοποιεί για κάθε νέα κράτηση, ακόμη και με κλειδωμένη οθόνη.</p>
    <div class="pwa-grid"><section class="pwa-card" id="pwaInstall" aria-labelledby="pwaInstallT"></section>
      <section class="pwa-card" id="pwaPush" aria-labelledby="pwaPushT"></section></div>
    <p class="pwa-stay">${icon('lock', 15)}<span>Σε αυτή τη συσκευή μένετε συνδεδεμένοι, αρκεί να ανοίγετε την εφαρμογή τουλάχιστον μία φορά τον μήνα.</span></p>
  </div>`;
}

const pwaHead = (id, ic, title, badge) => `<div class="pwa-head"><span class="pwa-ic">${icon(ic, 19)}</span>
  <div><b id="${id}">${title}</b>${badge ? `<span class="badge ${badge[1]}">${badge[0]}</span>` : ''}</div></div>`;

// Install: the browser's own offer where there is one, the steps of Safari on the iPhone, or where to find it.
function drawInstallCard() {
  const box = document.getElementById('pwaInstall');
  if (!box) return;
  let html;
  if (isStandalone()) {
    html = `${pwaHead('pwaInstallT', 'phonePay', 'Εφαρμογή στο κινητό', ['Εγκατεστημένη', 'green'])}
      <p>Ανοίγετε τη Διαχείριση από το εικονίδιο στην οθόνη σας, σαν κάθε άλλη εφαρμογή.</p>`;
  } else if (installPrompt) {
    html = `${pwaHead('pwaInstallT', 'phonePay', 'Εφαρμογή στο κινητό')}
      <p>Μπαίνει στην οθόνη σας με ένα πάτημα, χωρίς App Store ή Google Play.</p>
      <button type="button" class="btn sm" id="pwaInstallBtn">${icon('plus', 16)} Εγκατάσταση εφαρμογής</button>`;
  } else if (isIOS()) {
    html = `${pwaHead('pwaInstallT', 'phonePay', 'Εφαρμογή στο iPhone')}
      <ol class="pwa-steps">
        <li><span class="pwa-n">1</span><span>Στο Safari πατήστε <span class="pwa-key">${SAFARI_SHARE}</span> <b>Κοινοποίηση</b>.</span></li>
        <li><span class="pwa-n">2</span><span>Διαλέξτε <span class="pwa-key">${SAFARI_ADD}</span> <b>Προσθήκη στην οθόνη Αφετηρίας</b>.</span></li>
        <li><span class="pwa-n">3</span><span>Ανοίξτε τη Διαχείριση από το νέο εικονίδιο <b>Admin</b> και ενεργοποιήστε εκεί τις ειδοποιήσεις.</span></li>
      </ol>`;
  } else {
    html = `${pwaHead('pwaInstallT', 'phonePay', 'Εφαρμογή στο κινητό')}
      <p>${isAndroid() ? 'Στο Chrome ανοίξτε το μενού ⋮ και πατήστε «Εγκατάσταση εφαρμογής» ή «Προσθήκη στην αρχική οθόνη».'
        : 'Ανοίξτε αυτή τη σελίδα στο κινητό σας και προσθέστε τη στην αρχική οθόνη. Στον υπολογιστή, το Chrome και το Edge την εγκαθιστούν από το εικονίδιο στη γραμμή διευθύνσεων.'}</p>`;
  }
  box.innerHTML = html;
  const btn = document.getElementById('pwaInstallBtn');
  if (btn) {
    btn.onclick = async () => {
      const offer = installPrompt;
      if (!offer) return;
      offer.prompt();
      const choice = await offer.userChoice.catch(() => ({}));
      if (choice.outcome === 'accepted') installPrompt = null;
      drawInstallCard();
    };
  }
}

// Notifications of this device: on or off, what they are about, and what to do when the browser blocks them.
async function drawPushCard() {
  if (!$('#pwaPush')) return;
  const state = await pushState().catch(() => 'unsupported');
  const saved = state === 'on' ? await pushTopics().catch(() => null) : null;
  const chosen = Array.isArray(saved) ? saved : DEFAULT_TOPICS;
  const box = $('#pwaPush');
  if (!box) return;
  const BADGE = { on: ['Ενεργές', 'green'], off: ['Ανενεργές', 'gray'], denied: ['Μπλοκαρισμένες', 'red'], install: ['Πρώτα η εφαρμογή', 'amber'],
    unsupported: ['Δεν υποστηρίζονται', 'gray'] };
  const TEXT = {
    on: 'Έρχονται σε αυτή τη συσκευή, ακόμη και με κλειδωμένη οθόνη. Διαλέξτε για τι θέλετε να ειδοποιείστε.',
    off: 'Διαλέξτε για τι θέλετε να ειδοποιείστε σε αυτή τη συσκευή. Έρχονται ακόμη και με κλειδωμένη οθόνη.',
    denied: 'Οι ειδοποιήσεις είναι μπλοκαρισμένες για αυτή τη σελίδα. Επιτρέψτε τις από το εικονίδιο δίπλα στη διεύθυνση ή από τις ρυθμίσεις ειδοποιήσεων του κινητού, και ανοίξτε ξανά τη σελίδα.',
    install: 'Στο iPhone οι ειδοποιήσεις έρχονται μόνο στην εφαρμογή. Προσθέστε πρώτα τη Διαχείριση στην οθόνη Αφετηρίας και ανοίξτε την από το εικονίδιο.',
    unsupported: 'Αυτός ο browser δεν υποστηρίζει ειδοποιήσεις. Δοκιμάστε με Chrome, Edge, Firefox ή Safari.',
  };
  const topics = ['on', 'off'].includes(state) ? `<div class="pwa-topics" role="group" aria-label="Ειδοποιήσεις">${PUSH_TOPICS.map((k) => `<label>
    <input type="checkbox" data-topic="${k}" ${chosen.includes(k) ? 'checked' : ''}><span><b>${TOPIC_LABELS[k][0]}</b>${TOPIC_LABELS[k][1] ? `<small>${TOPIC_LABELS[k][1]}</small>` : ''}</span></label>`).join('')}</div>` : '';
  box.innerHTML = `${pwaHead('pwaPushT', 'bell', 'Ειδοποιήσεις', BADGE[state])}<p>${TEXT[state]}</p>${topics}
    ${state === 'off' ? `<button type="button" class="btn sm" id="pushOn">${icon('bell', 16)} Ενεργοποίηση ειδοποιήσεων</button>` : ''}
    ${state === 'on' ? '<button type="button" class="linklike small" id="pushOff">Απενεργοποίηση σε αυτή τη συσκευή</button>' : ''}`;
  const picked = () => $$('[data-topic]', box).filter((c) => c.checked).map((c) => c.dataset.topic);
  $('#pushOn', box)?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      // Straight from the tap: browsers ask for permission only in answer to one.
      const next = await enablePush({ topics: picked() });
      if (next === 'on') toast('Οι ειδοποιήσεις ενεργοποιήθηκαν', 'ok');
    } catch { toast('Οι ειδοποιήσεις δεν ενεργοποιήθηκαν σε αυτή τη συσκευή', 'err'); }
    drawPushCard();
  });
  if (state === 'on') {
    $$('[data-topic]', box).forEach((c) => c.onchange = async () => {
      try { await setPushTopics(picked()); toast('Αποθηκεύτηκε', 'ok'); } catch (err) { c.checked = !c.checked; toast(err.message, 'err'); }
    });
  }
  $('#pushOff', box)?.addEventListener('click', async () => {
    await disablePush().catch(() => {});
    toast('Οι ειδοποιήσεις απενεργοποιήθηκαν σε αυτή τη συσκευή', 'ok');
    drawPushCard();
  });
}

// Dashboard: a small card until the app is installed and its notifications are on (or the owner closes it).
async function appTip() {
  try { if (localStorage.getItem('appTip') === 'hidden') return ''; } catch { /* private mode */ }
  const push = await pushState().catch(() => 'unsupported');
  const installed = isStandalone();
  if (installed && ['on', 'unsupported'].includes(push)) return '';
  const [title, text] = installed
    ? ['Ειδοποιήσεις για νέες κρατήσεις', 'Ενεργοποιήστε τις ειδοποιήσεις σε αυτό το κινητό, για να μαθαίνετε αμέσως κάθε νέα κράτηση.']
    : ['Η Διαχείριση στο κινητό σας', 'Προσθέστε τη στην οθόνη σας σαν εφαρμογή και ενεργοποιήστε τις ειδοποιήσεις: μαθαίνετε αμέσως κάθε νέα κράτηση, ακόμη και με κλειδωμένη οθόνη.'];
  return `<div class="pwa-tip" id="appTip"><span class="pwa-ic">${icon(installed ? 'bell' : 'phonePay', 19)}</span>
    <div class="pwa-tip-text"><b>${title}</b><p>${text}</p></div>
    <a class="btn sm" href="?tab=settings" data-go="settings">Ρύθμιση</a>
    <button type="button" class="icon-btn" id="hideAppTip" title="Κλείσιμο" aria-label="Κλείσιμο">${icon('x', 16)}</button></div>`;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

// Viva Connect: the owner connects their Viva account with one button. Viva handles sign-up and verification.
function drawConnect(s, vc) {
  const box = $('#connectBox');
  const isv = s.payments.isv || null;
  const fee = [vc.feePercent ? `${String(vc.feePercent).replace('.', ',')}%` : '', vc.feeCents ? euro(vc.feeCents) : ''].filter(Boolean).join(' + ');
  const feeNote = `<p class="small muted" style="margin:.5rem 0 0">${fee ? `Χρέωση Kalimenu ανά πληρωμή: <b>${fee}</b> (όχι στο φιλοδώρημα).` : 'Το Kalimenu δεν κρατά προμήθεια από τις πληρωμές.'}
    Ισχύουν οι χρεώσεις της Viva για τις κάρτες. Τα χρήματα πάνε στον λογαριασμό Viva σας και από εκεί στην τράπεζά σας.</p>`;
  const demoField = vc.environment === 'demo' ? `<details style="margin-top:.6rem"><summary class="small">Δοκιμαστικό περιβάλλον: σύνδεση με Merchant ID</summary>
    <p class="small muted">Στο δοκιμαστικό περιβάλλον η σελίδα εγγραφής της Viva δεν ανοίγει. Βάλτε το Merchant ID του δοκιμαστικού σας λογαριασμού
      (demo.vivapayments.com → Settings → API Access).</p>
    <div style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center"><input class="input" id="isvMerchant" placeholder="Merchant ID" value="${esc(isv?.merchantId || '')}" style="max-width:340px">
    <button class="btn secondary" id="isvMerchantSave">Αποθήκευση</button></div></details>` : '';
  let body;
  if (isv?.merchantId) {
    body = `<b style="color:var(--green)">${icon('check', 16)} Συνδεδεμένο με Viva</b>
      <p class="small" style="margin:.3rem 0 .6rem">Λογαριασμός ${esc(isv.email || '')}${isv.verified ? '' : ' · <b>η Viva ελέγχει ακόμα τα στοιχεία σας</b>. Οι πληρωμές ενεργοποιούνται μόλις ολοκληρωθεί ο έλεγχος.'}</p>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center"><button class="btn secondary sm" id="isvRefresh">${icon('refresh', 16)} Έλεγχος κατάστασης</button>
      <button class="btn ghost sm" id="isvDisconnect">Αποσύνδεση</button></div>`;
  } else if (isv?.accountId) {
    body = `<b>Σχεδόν έτοιμο: ολοκληρώστε την εγγραφή στη Viva</b>
      <p class="small" style="margin:.3rem 0 .6rem">Στη σελίδα της Viva συμπληρώνετε τα στοιχεία της επιχείρησης και το IBAN σας (ή συνδέεστε αν έχετε ήδη λογαριασμό).
        Μετά γυρίστε εδώ και πατήστε «Έλεγχος κατάστασης».</p>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center"><a class="btn sm" href="${esc(isv.redirectUrl || '#')}" target="_blank" rel="noopener">${icon('external', 16)} Συνέχεια στη Viva</a>
      <button class="btn secondary sm" id="isvRefresh">${icon('refresh', 16)} Έλεγχος κατάστασης</button>
      <button class="btn ghost sm" id="isvDisconnect">Ακύρωση</button></div>`;
  } else {
    body = `<b>Σύνδεση με Viva σε 3 βήματα</b>
      <ol class="small" style="margin:.4rem 0 .6rem;padding-left:1.1rem">
        <li>Πατάτε «Σύνδεση με Viva».</li>
        <li>Στη σελίδα της Viva φτιάχνετε λογαριασμό (ή μπαίνετε στον υπάρχοντα) και δίνετε τα στοιχεία της επιχείρησης και το IBAN σας.</li>
        <li>Γυρίζετε εδώ. Μόλις η Viva εγκρίνει τον λογαριασμό, οι πελάτες πληρώνουν από το κινητό.</li>
      </ol>
      <div style="display:flex;gap:.5rem;flex-wrap:wrap;align-items:center"><input class="input" id="isvEmail" type="email" placeholder="E-mail επιχείρησης" value="${esc(s.restaurant?.email || '')}" style="max-width:280px">
      <button class="btn" id="isvStart">Σύνδεση με Viva</button></div>`;
  }
  box.innerHTML = body + demoField + feeNote;
  const run = async (fn) => { try { await fn(); } catch (err) { toast(err.message, 'err'); } };
  $('#isvStart', box)?.addEventListener('click', () => run(async () => {
    const win = window.open('', '_blank'); // opened on the click, so popup blockers allow it
    const r = await api('/api/admin/payments/viva-connect', { method: 'POST', body: { email: $('#isvEmail').value.trim() } })
      .catch((err) => { win?.close(); throw err; });
    if (win) win.location = r.redirectUrl; else location.href = r.redirectUrl;
    render();
  }));
  $('#isvRefresh', box)?.addEventListener('click', () => run(async () => {
    const r = await api('/api/admin/payments/viva-connect/refresh', { method: 'POST' });
    toast(r.isv?.merchantId ? 'Ο λογαριασμός Viva συνδέθηκε' : 'Η εγγραφή στη Viva δεν έχει ολοκληρωθεί ακόμα', r.isv?.merchantId ? 'ok' : '');
    render();
  }));
  $('#isvDisconnect', box)?.addEventListener('click', () => run(async () => {
    if (!confirm('Αποσύνδεση από τη Viva; Οι πελάτες δεν θα μπορούν να πληρώνουν από το κινητό.')) return;
    await api('/api/admin/payments/viva-connect', { method: 'DELETE' });
    render();
  }));
  $('#isvMerchantSave', box)?.addEventListener('click', () => run(async () => {
    await api('/api/admin/payments/viva-connect', { method: 'POST', body: { merchantId: $('#isvMerchant').value.trim() } });
    toast('Αποθηκεύτηκε', 'ok'); render();
  }));
  // Coming back from Viva, or still waiting: check the status once.
  if (isv?.accountId && !isv.merchantId && !drawConnect.checked) {
    drawConnect.checked = true;
    api('/api/admin/payments/viva-connect/refresh', { method: 'POST' }).then((r) => { if (r.isv?.merchantId) render(); }).catch(() => {});
  }
}

// Whether guests can pay by card from their phone right now, and what is missing if not.
function payStatus(s) {
  const p = s.payments;
  const line = (color, text) => `<p class="small" style="margin:.2rem 0 .6rem"><span class="badge ${color}">${text[0]}</span> ${text[1]}</p>`;
  if (p.provider === 'viva' || p.provider === 'viva-connect') {
    return line('green', ['Ενεργή', p.provider === 'viva' && p.environment !== 'live'
      ? 'Δοκιμαστικό περιβάλλον Viva: δεν χρεώνονται πραγματικές κάρτες. Για πραγματικές πληρωμές επιλέξτε «Πραγματικό» με τα κλειδιά του κανονικού λογαριασμού.'
      : 'Οι πελάτες βλέπουν «Πληρωμή» στο κινητό και πληρώνουν με κάρτα.']);
  }
  if (p.provider === 'demo') return line('amber', ['Δοκιμή', 'Δοκιμαστική λειτουργία χωρίς χρέωση.']);
  if (p.chosen === 'viva') return line('amber', ['Δεν ενεργοποιήθηκε', 'Συμπληρώστε τα κλειδιά Viva και πατήστε «Αποθήκευση».']);
  return line('gray', ['Ανενεργή', 'Οι πελάτες πληρώνουν στο τραπέζι. Επιλέξτε Viva Wallet για πληρωμή με κάρτα από το κινητό.']);
}

function renderSettings() {
  const s = settings;
  const vc = s.vivaConnect || { available: false };
  const chosen = s.payments.chosen === 'off' && s.payments.clientId ? 'viva' : s.payments.chosen || 'off';
  const dbInfo = s.database === 'postgres'
    ? 'PostgreSQL (ορίζεται με τη μεταβλητή DATABASE_URL).'
    : 'SQLite, στο αρχείο <code>data/taverna.db</code> του server. Για online φιλοξενία ορίστε <code>DATABASE_URL</code> ώστε να χρησιμοποιηθεί PostgreSQL.';
  $('#app').innerHTML = `${appPanel()}<div class="panel narrow">
    <h3>Ροή παραγγελιών</h3>
    <label class="switch"><input type="checkbox" id="approval" ${s.requireApproval ? 'checked' : ''}>
      <span><b>Έγκριση από το προσωπικό πριν την κουζίνα</b><br><span class="muted small">Ο σερβιτόρος βλέπει την παραγγελία, την καταχωρεί στο ταμείο/POS και την εγκρίνει.</span></span></label>
    <div class="note-box" data-gr-only><b>Σημαντικό για το myDATA.</b> Στην εστίαση με σερβίρισμα κάθε παραγγελία πρέπει να καταγράφεται ως
      «Δελτίο Παραγγελίας Εστίασης» από πιστοποιημένη ταμειακή ή πάροχο. Με ενεργή την έγκριση, το προσωπικό καταχωρεί την παραγγελία
      στο ταμείο σας. Συμβουλευτείτε τον λογιστή σας πριν την απενεργοποιήσετε.</div>

    <h3>Πληρωμή από το κινητό του πελάτη</h3>
    <p class="muted small" style="margin-top:0" data-us-only>Paying the check from the guest's phone is coming soon in the United States.
      Until then guests order and ask for the check from their phone, and you close it on your POS.</p>
    <p class="muted small" style="margin-top:0" data-gr-only>Ο πελάτης πληρώνει όλο τον λογαριασμό, μόνο τα δικά του πιάτα ή ίσο μερίδιο, με φιλοδώρημα.
      Τα χρήματα πάνε κατευθείαν στον δικό σας λογαριασμό Viva Wallet.</p>
    <div data-gr-only>${payStatus(s)}</div>
    <select class="input" id="payProvider" style="max-width:420px" data-gr-only>
      <option value="off" ${chosen === 'off' ? 'selected' : ''}>Απενεργοποιημένη (μετρητά ή κάρτα στη θέση)</option>
      ${vc.available ? `<option value="viva-connect" ${chosen === 'viva-connect' ? 'selected' : ''}>Viva Wallet · σύνδεση με ένα κουμπί (προτείνεται)</option>` : ''}
      <option value="viva" ${chosen === 'viva' ? 'selected' : ''}>${vc.available ? 'Viva Wallet · με δικά μου κλειδιά API' : 'Viva Wallet'}</option>
      ${s.demoPaymentsAllowed ? `<option value="demo" ${chosen === 'demo' ? 'selected' : ''}>Δοκιμαστική λειτουργία (χωρίς χρέωση)</option>` : ''}
    </select>
    ${vc.available ? `<div id="connectBox" class="note-box" style="margin-top:.7rem" data-gr-only></div>` : ''}
    <div id="vivaBox" class="note-box" style="margin-top:.7rem" data-gr-only>
      <b>Σύνδεση με τον δικό σας λογαριασμό Viva Wallet</b>
      <ol class="small" style="margin:.4rem 0 .6rem;padding-left:1.1rem">
        <li>Χρειάζεστε επαγγελματικό λογαριασμό στη <a href="https://www.viva.com/el-gr" target="_blank" rel="noopener">Viva</a> (δωρεάν). Για δοκιμές φτιάξτε και έναν στο
          <a href="https://demo.vivapayments.com" target="_blank" rel="noopener">demo.vivapayments.com</a>.</li>
        <li>Στη Viva: Settings → API Access → «Smart Checkout Credentials» → Client ID και Client Secret.</li>
        <li>Sales → Online Payments → Websites/Apps → «Add website/app» (νέα πηγή πληρωμών). Domain: <code>${esc(new URL(s.payments.returnUrl).host)}</code>,
          Success URL και Failure URL: <code>${esc(s.payments.returnUrl)}</code> <button class="mini inline" type="button" id="copyReturn" title="Αντιγραφή">${icon('copy', 14)}</button>.
          Κρατήστε τον 4ψήφιο κωδικό της πηγής (Source Code).</li>
        <li>Συμπληρώστε τα παρακάτω, πατήστε «Έλεγχος σύνδεσης» και μετά «Αποθήκευση». Κάντε μια δοκιμαστική πληρωμή από το QR ενός τραπεζιού.</li>
      </ol>
      <div class="two">
        <label class="field"><span>Client ID</span><input class="input" id="vivaId" value="${esc(s.payments.clientId || '')}" autocomplete="off"></label>
        <label class="field"><span>Client Secret ${s.payments.hasSecret ? '(αποθηκευμένο)' : ''}</span><input class="input" id="vivaSecret" type="password" placeholder="${s.payments.hasSecret ? '••••••••' : ''}" autocomplete="new-password"></label>
        <label class="field"><span>Source Code</span><input class="input" id="vivaSource" value="${esc(s.payments.sourceCode || '')}" inputmode="numeric"></label>
        <label class="field"><span>Περιβάλλον</span><select class="input" id="vivaEnv">
          <option value="demo" ${s.payments.environment !== 'live' ? 'selected' : ''}>Δοκιμαστικό (demo.vivapayments.com)</option>
          <option value="live" ${s.payments.environment === 'live' ? 'selected' : ''}>Πραγματικό</option></select></label>
      </div>
      <div style="display:flex;gap:.6rem;flex-wrap:wrap;align-items:center;margin-top:.6rem">
        <button class="btn secondary sm" type="button" id="vivaTest">${icon('check', 16)} Έλεγχος σύνδεσης</button>
        <span class="small" id="vivaTestOut"></span></div>
      <p class="small muted" style="margin:.5rem 0 0">Τα χρήματα πάνε κατευθείαν στον λογαριασμό Viva σας. Το Kalimenu δεν κρατά προμήθεια·
        ισχύουν μόνο οι χρεώσεις της Viva για τις κάρτες.</p>
    </div>
    <div class="two" style="margin-top:.6rem">
      <label class="field" data-gr-only><span>Επιλογές φιλοδωρήματος (%)</span><input class="input" id="tips" value="${esc((s.payments.tips || [0, 5, 10, 15]).join(', '))}"></label>
      <label class="switch" style="align-self:end"><input type="checkbox" id="roomCharge" ${s.payments.roomCharge ? 'checked' : ''}> Χρέωση στο δωμάτιο (ξενοδοχεία)</label>
    </div>

    <h3>Γλώσσες μενού</h3>
    <div class="checks">${s.allLanguages.map((l) => `<label><input type="checkbox" data-lang-on="${l}" ${s.languages.includes(l) ? 'checked' : ''}>${LANGUAGES[l].name}</label>`).join('')}</div>
    <label class="field" style="margin-top:.8rem;max-width:380px"><span>Προεπιλεγμένη γλώσσα</span><select class="input" id="defLang">
      ${s.allLanguages.map((l) => `<option value="${l}" ${s.defaultLanguage === l ? 'selected' : ''}>${LANGUAGES[l].name}</option>`).join('')}
    </select></label>
    <p class="muted small">Ο πελάτης βλέπει αυτόματα τη γλώσσα του κινητού του, εφόσον είναι διαθέσιμη.</p>

    <h3>Σύνδεση προσωπικού</h3>
    <p class="muted small" style="margin-top:0">Στείλτε αυτόν τον σύνδεσμο στους σερβιτόρους και στην κουζίνα. Ανοίγει από κινητό, tablet ή υπολογιστή· συνδέονται με το PIN τους.</p>
    <div class="copy-row"><input class="input" id="staffUrl" readonly value="${esc(s.staffUrl)}"><button class="btn secondary sm" id="copyStaff" type="button">Αντιγραφή</button></div>
    <p class="muted small">Κωδικός καταστήματος: <b>${esc(s.venue.slug)}</b></p>
    <p class="muted small">Ειδοποιήσεις με κλειδωμένη οθόνη: ο σερβιτόρος πατά «Ενεργοποίηση» στην οθόνη σερβιτόρου του κινητού του.</p>
    <p class="muted small">Στο iPhone: πρώτα «Προσθήκη στην οθόνη Αφετηρίας» και άνοιγμα από το εικονίδιο.</p>
    <div class="note-box small" style="margin-top:.6rem">Για ασφάλεια, τα PIN δουλεύουν μόνο σε συσκευές που έχετε εγκρίνει: την πρώτη φορά σε κάθε
      κινητό ή tablet βάζετε εσείς το e-mail και τον κωδικό σας στη σελίδα σύνδεσης προσωπικού. Αν χαθεί μια συσκευή ή φύγει κάποιος υπάλληλος,
      πατήστε «Αποσύνδεση όλων των συσκευών» και αλλάξτε το PIN του.
      <div style="margin-top:.5rem"><button class="btn secondary sm" type="button" id="resetDevices">Αποσύνδεση όλων των συσκευών</button></div></div>

    <h3>Σύνδεσμος μενού και παραλαβή</h3>
    <p class="muted small" style="margin-top:0">Το μενού σας χωρίς τραπέζι, για Instagram, Google Maps, το site σας και QR στην είσοδο.
      Αν ενεργοποιήσετε την παραλαβή, οι πελάτες παραγγέλνουν από εκεί και περνούν να την πάρουν.</p>
    <div class="copy-row"><input class="input" id="menuUrl" readonly value="${esc(s.menuUrl)}"><button class="btn secondary sm" id="copyMenu" type="button">Αντιγραφή</button>
      <a class="btn secondary sm" href="/api/admin/menu-qr.png" download>QR</a>
      <a class="btn secondary sm" href="/staff/qr?menu=1" target="_blank">Αφίσα</a></div>
    <div class="two" style="margin-top:.6rem">
      <label class="switch"><input type="checkbox" id="takeaway" ${s.takeaway?.enabled ? 'checked' : ''}> Παραγγελίες για παραλαβή</label>
      <label class="field"><span>Ελάχιστος χρόνος ετοιμασίας (λεπτά)</span><input class="input" id="takeMin" type="number" min="5" max="240" value="${esc(s.takeaway?.minMinutes || 20)}"></label>
    </div>

    <h3>Κάρτα πιστότητας και αξιολογήσεις</h3>
    <div class="two">
      <label class="switch"><input type="checkbox" id="loyOn" ${s.loyalty?.enabled ? 'checked' : ''}> Κάρτα πιστότητας</label>
      <label class="field"><span>Επισκέψεις για το δώρο</span><input class="input" id="loyVisits" type="number" min="2" max="50" value="${esc(s.loyalty?.visits || 5)}"></label>
      <label class="field"><span>Δώρο (ελληνικά)</span><input class="input" id="loyEl" maxlength="80" value="${esc(s.loyalty?.reward?.el || '')}" placeholder="π.χ. Δωρεάν γλυκό"></label>
      <label class="field"><span>Δώρο (αγγλικά)</span><input class="input" id="loyEn" maxlength="80" value="${esc(s.loyalty?.reward?.en || '')}" placeholder="e.g. Free dessert"></label>
    </div>
    <p class="muted small">Κάθε λογαριασμός που κλείνει μετρά μία επίσκεψη για το κινητό του πελάτη, χωρίς να δώσει στοιχεία.
      Όταν συμπληρωθούν, ο σερβιτόρος βλέπει το δώρο πάνω στην παραγγελία.</p>
    <label class="switch"><input type="checkbox" id="fbOn" ${s.feedback !== false ? 'checked' : ''}> Αξιολόγηση μετά τον λογαριασμό (οι ικανοποιημένοι πελάτες οδηγούνται στις κριτικές Google)</label>

    <h3>Προσωπικό με όνομα</h3>
    <p class="muted small" style="margin-top:0">Κάθε άτομο με δικό του PIN. Οι σερβιτόροι με ζώνες βλέπουν πρώτα τα δικά τους τραπέζια
      (π.χ. Γιάννης: Βεράντα, Μαρία: Παραλία). Οι ζώνες ορίζονται στις «Θέσεις & QR».</p>
    <div class="staff-list" id="staffList"></div>
    <button type="button" class="btn secondary sm" id="addMember">Προσθήκη ατόμου</button>

    <h3>Πόστα προετοιμασίας</h3>
    <p class="muted small" style="margin-top:0">Κάθε πόστο έχει δική του οθόνη και εκτυπωτή (Κουζίνα → επιλογή πόστου). Στις κατηγορίες του μενού
      ορίζετε ποιο πόστο τις ετοιμάζει.</p>
    <div id="stationList"></div>
    <button type="button" class="btn secondary sm" id="addStation">Προσθήκη πόστου</button>
    <label class="field" style="max-width:320px;margin-top:.8rem"><span>Προεπιλεγμένος χρόνος προετοιμασίας (λεπτά)</span>
      <input class="input" id="defPrep" type="number" min="1" max="180" value="${esc(s.defaultPrepMinutes)}"></label>

    <h3>PIN ρόλων (κοινά)</h3>
    <div class="two">
      <label class="field"><span>Διαχειριστής (τρέχον: ${esc(s.pins.admin)})</span><input class="input" id="pinAdmin" inputmode="numeric" placeholder="Νέο PIN, 4-8 ψηφία"></label>
      <label class="field"><span>Σερβιτόρος (τρέχον: ${esc(s.pins.waiter)})</span><input class="input" id="pinWaiter" inputmode="numeric" placeholder="Νέο PIN"></label>
      <label class="field"><span>Κουζίνα (τρέχον: ${esc(s.pins.kitchen)})</span><input class="input" id="pinKitchen" inputmode="numeric" placeholder="Νέο PIN"></label>
    </div>

    <details class="advanced"><summary>Για προχωρημένους</summary>
      <label class="field"><span>Διεύθυνση που ανοίγουν τα QR. Αφήστε το κενό, εκτός αν έχετε δικό σας domain.</span>
        <input class="input" id="baseUrl" value="${esc(s.publicBaseUrl)}" placeholder="${esc(location.origin)}"></label>
      <p class="small">Βάση δεδομένων: ${dbInfo}</p>
    </details>

    <div style="margin-top:1.2rem"><button class="btn" id="save">Αποθήκευση ρυθμίσεων</button></div>
  </div>`;
  // Named staff members
  let members = (s.staff || []).map((m) => ({ ...m }));
  const ROLE_EL = { waiter: 'Σερβιτόρος', kitchen: 'Κουζίνα / μπαρ', admin: 'Διαχείριση' };
  const drawMembers = () => {
    $('#staffList').innerHTML = members.map((m, i) => `<div class="member" data-i="${i}">
      <input class="input" data-f="name" placeholder="Όνομα" value="${esc(m.name || '')}">
      <select class="input" data-f="role">${Object.entries(ROLE_EL).map(([k, l]) => `<option value="${k}" ${m.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input class="input" data-f="pin" inputmode="numeric" placeholder="PIN" value="${esc(m.pin || '')}">
      <div class="checks">${s.zones.length ? s.zones.map((z) => `<label><input type="checkbox" data-zone="${esc(z)}" ${(m.zones || []).includes(z) ? 'checked' : ''}>${esc(z)}</label>`).join('') : '<span class="muted small">Χωρίς ζώνες</span>'}</div>
      <button type="button" class="mini" data-rm="${i}" title="Αφαίρεση">${icon('trash', 15)}</button>
    </div>`).join('') || '<p class="muted small">Δεν υπάρχουν άτομα. Μπορείτε να χρησιμοποιείτε μόνο τα κοινά PIN ρόλων.</p>';
    $$('#staffList [data-rm]').forEach((b) => b.onclick = () => { readMembers(); members.splice(Number(b.dataset.rm), 1); drawMembers(); });
  };
  const readMembers = () => {
    members = $$('#staffList .member').map((row, i) => ({
      id: members[i].id, name: $('[data-f=name]', row).value.trim(), role: $('[data-f=role]', row).value, pin: $('[data-f=pin]', row).value.trim(),
      zones: $$('[data-zone]', row).filter((c) => c.checked).map((c) => c.dataset.zone),
    }));
    return members;
  };
  $('#addMember').onclick = () => { readMembers(); members.push({ name: '', role: 'waiter', pin: '', zones: [] }); drawMembers(); };
  drawMembers();
  // Stations
  let stations = (s.stations || []).map((x) => ({ ...x }));
  const drawStations = () => {
    $('#stationList').innerHTML = stations.map((st, i) => `<div class="toolbar" data-st="${i}">
      <input class="input" data-f="name" value="${esc(st.name)}" style="max-width:260px">
      <span class="muted small">κωδικός: ${esc(st.id || '(νέο)')}</span>
      ${st.id === 'kitchen' ? '' : `<button type="button" class="mini" data-rmst="${i}">${icon('trash', 15)}</button>`}</div>`).join('');
    $$('[data-rmst]').forEach((b) => b.onclick = () => { readStations(); stations.splice(Number(b.dataset.rmst), 1); drawStations(); });
  };
  const readStations = () => {
    stations = $$('#stationList [data-st]').map((row, i) => ({ id: stations[i].id, name: $('[data-f=name]', row).value.trim() }));
    return stations;
  };
  $('#addStation').onclick = () => {
    readStations();
    const name = prompt('Όνομα πόστου (π.χ. Pool bar, Ζαχαροπλαστείο):');
    if (!name) return;
    const base = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'station';
    let id = base; for (let n = 2; stations.some((x) => x.id === id); n++) id = `${base}${n}`;
    stations.push({ id: id.slice(0, 20), name }); drawStations();
  };
  drawStations();
  const syncViva = () => {
    $('#vivaBox').hidden = $('#payProvider').value !== 'viva';
    if ($('#connectBox')) $('#connectBox').hidden = $('#payProvider').value !== 'viva-connect';
  };
  $('#payProvider').onchange = syncViva;
  syncViva();
  $('#copyReturn').onclick = async () => {
    try { await navigator.clipboard.writeText(s.payments.returnUrl); toast('Αντιγράφηκε', 'ok'); } catch { /* shown on the page */ }
  };
  $('#vivaTest').onclick = async () => {
    const out = $('#vivaTestOut');
    out.textContent = 'Έλεγχος…'; out.style.color = '';
    try {
      await api('/api/admin/payments/viva-test', { method: 'POST', body: { clientId: $('#vivaId').value.trim(), clientSecret: $('#vivaSecret').value.trim(), environment: $('#vivaEnv').value } });
      out.textContent = 'Η Viva δέχτηκε τα κλειδιά. Πατήστε «Αποθήκευση».'; out.style.color = 'var(--green)';
    } catch (err) { out.textContent = err.message; out.style.color = 'var(--red)'; }
  };
  if (vc.available) drawConnect(s, vc);
  drawInstallCard();
  drawPushCard();
  $('#copyMenu').onclick = async () => {
    try { await navigator.clipboard.writeText(s.menuUrl); toast('Ο σύνδεσμος αντιγράφηκε', 'ok'); } catch { $('#menuUrl').select(); }
  };
  $('#resetDevices').onclick = async () => {
    if (!confirm('Όλες οι συσκευές του προσωπικού θα χρειαστούν ξανά έγκριση από εσάς (e-mail και κωδικό). Συνέχεια;')) return;
    try { await api('/api/admin/devices/reset', { method: 'POST' }); toast('Οι συσκευές αποσυνδέθηκαν', 'ok'); } catch (err) { toast(err.message, 'err'); }
  };
  $('#copyStaff').onclick = async () => {
    try { await navigator.clipboard.writeText(s.staffUrl); toast('Ο σύνδεσμος αντιγράφηκε', 'ok'); } catch { $('#staffUrl').select(); }
  };
  $('#save').onclick = async () => {
    const body = {
      requireApproval: $('#approval').checked,
      payments: {
        provider: $('#payProvider').value, clientId: $('#vivaId').value.trim(), clientSecret: $('#vivaSecret').value.trim(),
        sourceCode: $('#vivaSource').value.trim(), environment: $('#vivaEnv').value, roomCharge: $('#roomCharge').checked,
        tips: $('#tips').value.split(/[,\s]+/).filter(Boolean).map(Number),
      },
      languages: $$('[data-lang-on]').filter((c) => c.checked).map((c) => c.dataset.langOn),
      defaultLanguage: $('#defLang').value,
      pins: { admin: $('#pinAdmin').value.trim(), waiter: $('#pinWaiter').value.trim(), kitchen: $('#pinKitchen').value.trim() },
      publicBaseUrl: $('#baseUrl').value.trim(),
      staff: readMembers(), stations: readStations(), defaultPrepMinutes: $('#defPrep').value,
      takeaway: { enabled: $('#takeaway').checked, minMinutes: $('#takeMin').value },
      loyalty: { enabled: $('#loyOn').checked, visits: $('#loyVisits').value, reward: { el: $('#loyEl').value, en: $('#loyEn').value } },
      feedback: $('#fbOn').checked,
    };
    try { await api('/api/admin/settings', { method: 'PUT', body }); toast('Οι ρυθμίσεις αποθηκεύτηκαν', 'ok'); render(); }
    catch (err) { toast(err.message, 'err'); }
  };
}
