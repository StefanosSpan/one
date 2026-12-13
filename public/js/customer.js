import { $, $$, esc, api, toast, sheet, stream, hm } from './util.js';
import { LANGUAGES, STRINGS, pick, money, setCurrency } from './i18n.js';
import { applyTheme, applyBrand } from './theme.js';
import { icon } from './icons.js';

const token = location.pathname.split('/').filter(Boolean)[1];
// /t/<spot token>: a table, room or sunbed. /m/<venue code>: the public menu link, with optional pick-up orders.
const MODE = location.pathname.startsWith('/m/') ? 'menu' : 'table';
const API = MODE === 'menu' ? `/api/public/menu/${token}` : `/api/public/table/${token}`;
const PICKUP_KEY = `pickups:${token}`;
const CART_KEY = `cart:${token}`;
const LANG_KEY = 'lang';

const S = {
  data: null,
  lang: 'el',
  tab: 'menu',
  filter: 'all',
  query: '',
  cart: load(CART_KEY, []),
  state: { orders: [], calls: [], bill: { total: 0, paid: 0, due: 0 } },
  seenOrders: 0,
  receipt: load(`receipt:${token}`, null),
};

function load(key, fallback) {
  try { return JSON.parse(sessionStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveCart() {
  try { sessionStorage.setItem(CART_KEY, JSON.stringify(S.cart)); } catch { /* private mode */ }
}

const t = (key) => STRINGS[S.lang]?.[key] ?? STRINGS.en[key] ?? key;
// Text with placeholders, e.g. tf('readyIn', { n: 15 }).
// Random id of this phone (for loyalty); no personal data.
function guestId() {
  try {
    let id = localStorage.getItem('guestId');
    if (!id) { id = crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`; localStorage.setItem('guestId', id); }
    return id;
  } catch { return ''; }
}
const tf = (key, vars) => t(key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const tr = (obj) => pick(obj, S.lang, S.data?.defaultLanguage);
const fmt = (c) => money(c, S.lang);
const itemById = (id) => S.data.items.find((i) => i.id === id);
const spot = () => (MODE === 'menu' ? (canOrderSafe() ? t('takeaway') : '') : `${t(S.data.table.kind || 'table')} ${S.data.table.label}`);
const canOrderSafe = () => S.data?.features?.ordering !== false;
const callLabel = () => (S.data.table.kind === 'table' ? t('callWaiter') : t('callService'));

function errorText(e) {
  if (e.code === 'too_many_requests') return t('tooMany');
  if (e.code === 'item_unavailable') return t('itemUnavailable');
  if (e.code === 'invalid_table') return t('invalidTable');
  if (e.code === 'venue_inactive') return t('venueInactive');
  if (e.code === 'option_required' || e.code === 'bad_option') return t('chooseRequired');
  return t('error');
}

function setFavicon(url) {
  if (!url) return;
  let link = document.querySelector('link[rel="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.append(link); }
  link.href = url;
  let apple = document.querySelector('link[rel="apple-touch-icon"]');
  if (!apple) { apple = document.createElement('link'); apple.rel = 'apple-touch-icon'; document.head.append(apple); }
  apple.href = url;
}

// Price of one unit of a cart line: dish price plus the chosen options.
function unitPrice(line) {
  const item = itemById(line.id);
  if (!item) return 0;
  return item.price_cents + (line.options || []).reduce((sum, [g, c]) => sum + (item.options?.[g]?.choices?.[c]?.price_cents || 0), 0);
}
const optionText = (item, picks = []) => picks
  .map(([g, c]) => item.options?.[g]?.choices?.[c])
  .filter(Boolean)
  .map((c) => `${tr(c.name)}${c.price_cents ? ` +${fmt(c.price_cents)}` : ''}`)
  .join(', ');

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  try {
    S.data = await api(API);
  } catch (e) {
    const lang = (navigator.language || 'en').slice(0, 2);
    S.lang = STRINGS[lang] ? lang : 'en';
    $('#app').innerHTML = `<div class="empty">${icon('qr', 36)}<p>${esc(e.code === 'invalid_table' || e.code === 'venue_inactive' ? errorText(e) : t('error'))}</p></div>`;
    return;
  }
  S.lang = chooseLanguage();
  setCurrency(S.data.currency);
  document.title = S.data.restaurant.name;
  applyTheme(S.data.restaurant.theme);
  applyBrand(S.data.restaurant.brandColor);
  setFavicon(S.data.restaurant.logoUrl);
  $('#bottom').hidden = false;
  const payResult = new URLSearchParams(location.search).get('pay');
  if (homeOn() && !payResult && !seenHome()) S.tab = 'home';
  bindChrome();
  // The venue name appears in the top bar once the big header has scrolled away.
  const syncTop = () => $('.top').classList.toggle('scrolled', !['menu', 'home'].includes(S.tab) || window.scrollY > 90);
  window.addEventListener('scroll', syncTop, { passive: true });
  document.addEventListener('click', () => requestAnimationFrame(syncTop));
  syncTop();
  renderAll();
  // Back from the payment page (Viva Wallet).
  if (payResult) {
    toast(t(payResult === 'ok' ? 'paymentOk' : 'paymentFailed'), payResult === 'ok' ? 'ok' : 'err');
    history.replaceState(null, '', location.pathname);
    if (payResult === 'ok') switchTab('order');
  }

  if (MODE === 'menu') { loadPickups(); setInterval(loadPickups, 20_000); return; }
  stream(`${API}/stream`, { state: onState, menu: refreshMenu, receipt: onReceipt }, (online) => {
    const el = $('#offline');
    el.hidden = online;
    el.textContent = t('offline');
  });
}

function chooseLanguage() {
  const available = S.data.languages;
  let saved;
  try { saved = localStorage.getItem(LANG_KEY); } catch { /* ignore */ }
  if (saved && available.includes(saved)) return saved;
  // Some menus open in their own language whatever the phone's (the New York demo opens in English).
  if (S.data.startLanguage && available.includes(S.data.startLanguage)) return S.data.startLanguage;
  for (const l of navigator.languages || [navigator.language]) {
    const code = String(l).slice(0, 2).toLowerCase();
    if (available.includes(code)) return code;
  }
  return available.includes('en') ? 'en' : S.data.defaultLanguage;
}

async function refreshMenu() {
  try {
    S.data = await api(API);
    if (!S.data.languages.includes(S.lang)) S.lang = chooseLanguage();
    applyTheme(S.data.restaurant.theme);
    applyBrand(S.data.restaurant.brandColor);
    // Drop cart lines (or option picks) that no longer exist after the owner edited the menu.
    S.cart = S.cart.filter((l) => itemById(l.id)).map((l) => ({
      ...l, options: (l.options || []).filter(([g, c]) => itemById(l.id).options?.[g]?.choices?.[c]),
    }));
    saveCart();
    renderAll(true);
  } catch { /* keep current menu */ }
}

function onReceipt(r) {
  S.receipt = r;
  try { sessionStorage.setItem(`receipt:${token}`, JSON.stringify(r)); } catch { /* ignore */ }
  toast(t('receiptReady'), 'ok');
  switchTab('order');
}

const receiptCard = () => (S.receipt ? `<div class="receipt-card">
    <div><b>${esc(t('receipt'))}</b><span class="muted small">Νο ${esc(S.receipt.number)}</span></div>
    <a class="btn secondary sm" href="${esc(S.receipt.url)}?lang=${S.lang}" target="_blank">${esc(t('viewReceipt'))}</a>
  </div>${feedbackCard()}` : '');

// "How was it?" after the bill: 1–5 stars; happy guests are invited to leave a Google review.
function feedbackCard() {
  if (S.data.feedback === false || !S.receipt) return '';
  const key = `fb:${S.receipt.url}`;
  let sent = null;
  try { sent = localStorage.getItem(key); } catch { /* ignore */ }
  if (sent) return sent.startsWith('http') ? `<div class="feedback"><p>${esc(t('rateGoogle'))}</p>
    <a class="btn block" href="${esc(sent)}" target="_blank" rel="noopener">${icon('star', 16)} ${esc(t('writeReview'))}</a></div>`
    : `<div class="feedback"><p>${esc(t('rateThanks'))}</p></div>`;
  return `<div class="feedback" id="fb"><b>${esc(t('rateUs'))}</b>
    <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" aria-label="${n}">${icon('star', 28)}</button>`).join('')}</div>
    <div id="fbMore" hidden><textarea class="input" id="fbText" rows="2" maxlength="1000" placeholder="${esc(t('commentPh'))}"></textarea>
      <button class="btn block" id="fbSend" style="margin-top:.5rem">${esc(t('send'))}</button></div></div>`;
}

function bindFeedback() {
  const box = $('#fb');
  if (!box) return;
  let rating = 0;
  const send = async () => {
    try {
      const r = await api(`/api/public/receipt/${S.receipt.url.split('/').pop()}/feedback`, { method: 'POST',
        body: { rating, comment: $('#fbText')?.value || '', lang: S.lang } });
      try { localStorage.setItem(`fb:${S.receipt.url}`, r.reviewUrl || '1'); } catch { /* ignore */ }
    } catch { try { localStorage.setItem(`fb:${S.receipt.url}`, '1'); } catch { /* ignore */ } }
    renderMain();
  };
  $$('[data-star]', box).forEach((b) => b.onclick = () => {
    rating = Number(b.dataset.star);
    $$('[data-star]', box).forEach((x) => x.classList.toggle('on', Number(x.dataset.star) <= rating));
    if (rating >= 4) send(); else { $('#fbMore').hidden = false; $('#fbText').focus(); }
  });
  $('#fbSend')?.addEventListener('click', send);
}

// Loyalty card: stamps for settled visits from this phone.
async function loyaltyCard() {
  if (MODE !== 'table' || !S.data.loyalty) return '';
  let l = null;
  try { l = (await api(`${API}/loyalty?guest=${encodeURIComponent(guestId())}`)).loyalty; } catch { /* ignore */ }
  if (!l) return '';
  const reward = tr(l.reward);
  return `<div class="loyalty ${l.ready ? 'ready' : ''}"><div class="loy-head">${icon('gift', 18)}<b>${esc(t('loyaltyCard'))}</b>
      <span class="muted small">${esc(reward)}</span></div>
    <div class="stamps">${Array.from({ length: l.needed }, (_, i) => `<i class="${i < l.visits ? 'on' : ''}"></i>`).join('')}</div>
    <p class="small">${esc(l.ready ? tf('loyaltyReady', { r: reward }) : tf('loyaltyProgress', { n: l.visits, m: l.needed }))}</p></div>`;
}
async function showLoyalty(where) {
  const html = await loyaltyCard();
  const box = $(where);
  if (box && html) box.innerHTML = html;
}

function onState(state) {
  const prev = new Map(S.state.orders.map((o) => [o.id, o.status]));
  S.state = state;
  for (const o of state.orders) {
    const before = prev.get(o.id);
    if (before && before !== o.status) {
      if (o.status === 'ready') { toast(t('status_ready'), 'ok'); navigator.vibrate?.(200); }
      else if (o.status === 'accepted' && before === 'pending') toast(`${t('order')} #${o.id}: ${t('status_accepted')}`, 'ok');
      else if (o.status === 'rejected') toast(`${t('order')} #${o.id}: ${t('status_rejected')}`, 'err');
    }
  }
  renderBottom();
  if (S.tab === 'order') renderOrder();
  else if (S.tab === 'home') renderHome();
}

// ---------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------
function bindChrome() {
  $('#langBtn').addEventListener('click', openLanguages);
  $$('.tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  $('#cartBar').addEventListener('click', openCart);
  // Service buttons are re-rendered with each view, so listen on the container.
  $('#app').addEventListener('click', (e) => {
    if (e.target.closest('#callBtn')) callWaiter();
    else if (e.target.closest('#billBtn')) openBill();
  });
}

function switchTab(tab) {
  S.tab = tab;
  enterNext = true;
  if (tab !== 'home') markHomeSeen();
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  if (tab === 'order') S.seenOrders = S.state.orders.length;
  renderMain();
  renderBottom();
  window.scrollTo({ top: 0 });
}

function renderAll(keepScroll = false) {
  const y = window.scrollY;
  const r = S.data.restaurant;
  document.documentElement.lang = S.lang;
  $('#logo').hidden = !r.logoUrl;
  $('#logo').innerHTML = r.logoUrl ? `<img src="${esc(r.logoUrl)}" alt="">` : '';
  $('#rname').textContent = r.name;
  $('#langBtn').innerHTML = `${icon('globe', 15)}${LANGUAGES[S.lang].short}`;
  $$('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
  const orderTab = $('.tabs button[data-tab="order"]');
  if (orderTab) orderTab.hidden = !canOrder();
  $('.tabs button[data-tab="home"]').hidden = !homeOn();
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
  renderMain();
  renderBottom();
  if (keepScroll) window.scrollTo({ top: y });
}

function renderMain() {
  if (S.tab === 'home') renderHome();
  else if (S.tab === 'menu') renderMenu();
  else if (S.tab === 'order') renderOrder();
  else renderInfo();
}

// What the venue's plan allows: ordering from the table, calling the waiter.
const canOrder = () => S.data.features?.ordering !== false;
const canCall = () => S.data.features?.calls !== false;

function serviceRow() {
  if (!canCall()) return '';
  const waiterOpen = S.state.calls.some((c) => c.type === 'waiter');
  const billOpen = S.state.calls.some((c) => c.type === 'bill');
  return `<div class="service">
    <button id="callBtn" class="${waiterOpen ? 'on' : ''}">${icon(waiterOpen ? 'check' : 'bell', 17)}${esc(waiterOpen ? t('waiterOnWay') : callLabel())}</button>
    <button id="billBtn" class="${billOpen ? 'on' : ''}">${icon(billOpen ? 'check' : 'receipt', 17)}${esc(t('requestBill'))}</button>
  </div>`;
}

function renderBottom() {
  const count = S.cart.reduce((s, l) => s + l.qty, 0);
  const total = S.cart.reduce((s, l) => s + unitPrice(l) * l.qty, 0);
  $('#cartBar').hidden = count === 0 || S.tab === 'info' || S.tab === 'home' || !canOrder();
  $('#cartCount').textContent = count;
  $('#cartTotal').textContent = fmt(total);
  const svc = $('.service');
  if (svc) svc.outerHTML = serviceRow();
  $('#orderDot').hidden = !(S.state.orders.length > S.seenOrders && S.tab !== 'order')
    && !S.state.orders.some((o) => o.status === 'ready');
}

function venueHeader({ service = true } = {}) {
  const r = S.data.restaurant;
  return `
    ${r.coverUrl ? `<div class="cover"><img src="${esc(r.coverUrl)}" alt="" onerror="this.remove()"></div>` : ''}
    <section class="venue ${r.coverUrl ? 'on-cover' : ''} ${r.logoUrl ? 'with-logo' : ''}">
      ${r.logoUrl ? `<img class="venue-logo" src="${esc(r.logoUrl)}" alt="${esc(r.name)}" onerror="this.remove()">` : ''}
      <div class="venue-text">
        <h1>${esc(r.name)}</h1>
        ${tr(r.description) ? `<p>${esc(tr(r.description))}</p>` : ''}
        <div class="meta">${spot() ? `<span class="spot"><b>${esc(spot())}</b></span>` : ''}${tr(r.hours) ? `<span>${esc(tr(r.hours))}</span>` : ''}</div>
      </div>
    </section>
    ${service ? serviceRow() : ''}
    ${service && MODE === 'menu' && !canOrder() ? `<p class="menu-only">${icon('info', 15)} ${esc(t('menuOnly'))}</p>` : ''}`;
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------
const FILTERS = ['all', 'vegetarian', 'vegan', 'gluten_free', 'spicy'];

function visibleItems() {
  const q = S.query.trim().toLowerCase();
  return S.data.items.filter((i) => {
    if (S.filter === 'vegetarian' && !(i.tags.includes('vegetarian') || i.tags.includes('vegan'))) return false;
    if (S.filter !== 'all' && S.filter !== 'vegetarian' && !i.tags.includes(S.filter)) return false;
    if (q) {
      const hay = `${tr(i.name)} ${tr(i.description)} ${i.name.el || ''} ${i.name.en || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// The dishes rise into place when the menu is opened (not when it is drawn again after adding a dish or searching).
let enterNext = true;

function renderMenu() {
  const enter = enterNext;
  enterNext = false;
  $('#app').classList.remove('enter');
  const items = visibleItems();
  const usedFilters = FILTERS.filter((f) => f === 'all' || S.data.items.some((i) => i.tags.includes(f)));
  const cats = S.data.categories.filter((c) => items.some((i) => i.category_id === c.id));

  const ann = S.data.announcement;
  const hh = S.data.happyHour;
  $('#app').innerHTML = `
    ${venueHeader()}
    ${ann ? `<button class="announce" id="announce">${ann.itemId && itemById(ann.itemId)?.image_url ? `<img src="${esc(itemById(ann.itemId).image_url)}" alt="" onerror="this.remove()">` : ''}
      <span>${esc(tr(ann.text) || tr(itemById(ann.itemId)?.name || {}))}</span>${ann.itemId ? icon('chevron', 16) : ''}</button>` : ''}
    ${hh ? `<div class="happy-bar">${icon('clock', 15)}<b>${esc(tr(hh.label) || t('happyHour'))}</b>${hh.to ? `<span>${esc(tf('happyUntil', { t: hh.to }))}</span>` : ''}</div>` : ''}
    <div class="search">${icon('search', 17)}
      <input class="input" id="q" type="search" placeholder="${esc(t('search'))}" value="${esc(S.query)}"></div>
    <div class="chips" id="filters">
      ${usedFilters.map((f) => `<button class="chip ${S.filter === f ? 'active' : ''}" data-f="${f}">${esc(t(f))}</button>`).join('')}
    </div>
    <div class="catnav" id="catnav"><div class="chips">
      ${cats.map((c) => `<button class="chip" data-cat="${c.id}">${esc(tr(c.name))}</button>`).join('')}<i class="ink" aria-hidden="true"></i>
    </div></div>
    ${cats.length ? cats.map((c) => {
    const list = items.filter((i) => i.category_id === c.id);
    return `
      <h2 class="section-title" id="cat-${c.id}"><span>${esc(tr(c.name))}</span><small>${list.length}</small></h2>
      <div class="dish-list">${list.map(dishRow).join('')}</div>`;
  }).join('') : `<div class="empty"><p>${esc(t('noResults'))}</p></div>`}
    ${canRate() ? '<div class="review-card" id="menuReview"></div>' : ''}
    ${menuNotices(items)}
  `;
  mountReview($('#menuReview'));
  if (enter) {
    $$('#app .section-title, #app .dish').slice(0, 14).forEach((el, n) => el.style.setProperty('--n', n));
    $('#app').classList.add('enter');
  }

  $('#announce')?.addEventListener('click', () => { if (ann.itemId && itemById(ann.itemId)) openItem(ann.itemId); });
  const q = $('#q');
  q.addEventListener('input', () => {
    S.query = q.value;
    const pos = q.selectionStart;
    renderMenu();
    const nq = $('#q'); nq.focus(); nq.setSelectionRange(pos, pos);
  });
  $$('#filters .chip').forEach((b) => b.addEventListener('click', () => { S.filter = b.dataset.f; renderMenu(); }));
  $$('#catnav .chip').forEach((b) => b.addEventListener('click', () => {
    $(`#cat-${b.dataset.cat}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  $$('.dish').forEach((el) => el.addEventListener('click', (e) => {
    const id = Number(el.dataset.id);
    if (e.target.closest('.add')) quickAdd(id); else openItem(id);
  }));
  setupScrollSpy();
}

let spyHandler;
function setupScrollSpy() {
  if (spyHandler) window.removeEventListener('scroll', spyHandler);
  const chips = $$('#catnav .chip');
  const titles = $$('.section-title');
  if (!chips.length) return;
  let current;
  const ink = $('#catnav .ink');
  // The line under the categories slides to the one in view, and follows it when the menu's fonts arrive.
  const placeInk = () => {
    const active = chips.find((c) => c.classList.contains('active'));
    if (active && ink) { ink.style.setProperty('--x', `${active.offsetLeft}px`); ink.style.setProperty('--w', `${active.offsetWidth}px`); }
  };
  if ('ResizeObserver' in window) { const ro = new ResizeObserver(placeInk); chips.forEach((c) => ro.observe(c)); }
  document.fonts?.ready.then(placeInk);
  const activate = (id) => {
    if (id === current) return;
    current = id;
    chips.forEach((c) => c.classList.toggle('active', c.dataset.cat === id));
    const active = chips.find((c) => c.dataset.cat === id);
    placeInk();
    if (active) active.parentElement.scrollTo({ left: Math.max(0, active.offsetLeft - active.parentElement.offsetLeft - 16), behavior: 'smooth' });
  };
  let ticking = false;
  spyHandler = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      let id = titles[0]?.id;
      for (const el of titles) if (el.getBoundingClientRect().top < 130) id = el.id;
      if (id) activate(id.replace('cat-', ''));
    });
  };
  window.addEventListener('scroll', spyHandler, { passive: true });
  spyHandler();
}

// Notices at the end of the menu (and in Info) that the law asks for, with the privacy notice for guests.
function menuNotices(items = S.data.items) {
  const r = S.data.restaurant;
  const us = r.market === 'us';
  const lines = [t('allergyNotice')];
  if (us) lines.push(t('pricesBeforeTax'), t('rawAdvisory'));
  else {
    lines.push(t('pricesAllTaxes'), t('receiptNotice'));
    if (r.responsible) lines.push(`${t('responsible')}: ${r.responsible}`);
  }
  if (items.some((i) => i.tags.includes('frozen'))) lines.push(t('frozenNote'));
  const site = r.site || location.origin.replace(/\/\/[^.]+\.(?=[^.]+\.[^.]+$)/, '//');
  return `<footer class="notices">${lines.map((l) => `<p>${esc(l)}</p>`).join('')}
    <p class="notice-links"><a href="${esc(site)}/privacy#guests" target="_blank" rel="noopener">${esc(t('privacy'))}</a> ·
      ${esc(t('menuBy'))} <a href="${esc(site)}/" target="_blank" rel="noopener">Kalimenu</a></p></footer>`;
}

function dietText(i) {
  const out = [];
  if (i.tags.includes('vegan')) out.push(t('vegan'));
  else if (i.tags.includes('vegetarian')) out.push(t('vegetarian'));
  if (i.tags.includes('gluten_free')) out.push(t('gluten_free'));
  if (i.tags.includes('frozen')) out.push(`* ${t('frozen')}`);
  return out.join(' · ');
}

// Price as shown: "Included" at all-inclusive spots, the happy hour price next to the struck-out normal price.
function priceHtml(i) {
  if (i.included) return `<span class="price incl">${esc(t('included'))}</span>`;
  if (i.happy) return `<span class="price happy"><s>${fmt(i.base_price_cents)}</s> ${fmt(i.price_cents)}</span>`;
  return `<span class="price">${fmt(i.price_cents)}</span>`;
}

function dishMeta(i, withPrice = true) {
  const parts = [];
  if (withPrice) parts.push(priceHtml(i));
  if (i.available && i.lowStock) parts.push(`<span class="low">${esc(tf('lastPortions', { n: i.lowStock }))}</span>`);
  if (!i.available) parts.push(`<span class="soldout">${esc(t('unavailable'))}</span>`);
  if (i.tags.includes('popular')) parts.push(`<span class="pop">${esc(t('popular'))}</span>`);
  if (i.tags.includes('new')) parts.push(`<span class="pop">${esc(t('new'))}</span>`);
  if (i.tags.includes('spicy')) parts.push(`<span class="spicy">${esc(t('spicy'))}</span>`);
  const diet = dietText(i);
  if (diet) parts.push(`<span class="diet">${esc(diet)}</span>`);
  return parts.length ? `<div class="dish-meta">${parts.join('')}</div>` : '';
}

// Dish photos fade in once loaded; a photo already shown appears at once when the list is drawn again.
const shownPhotos = new Set();
window.kmPhoto = (img) => { img.classList.add('ready'); shownPhotos.add(img.getAttribute('src')); };

function dishRow(i) {
  const inCart = S.cart.filter((l) => l.id === i.id).reduce((s, l) => s + l.qty, 0);
  // The add button shows how many are already in the cart.
  const add = i.available && canOrder()
    ? `<span class="add${inCart ? ' has' : ''}" role="button" aria-label="${esc(t('add'))}">${inCart ? `<b>${inCart}</b>` : icon('plus', 16)}</span>` : '';
  const name = `${esc(tr(i.name))}${i.tags.includes('frozen') ? ' *' : ''}`;
  const desc = tr(i.description) ? `<div class="dish-desc">${esc(tr(i.description))}</div>` : '';
  // Without a photo the dish reads like a printed menu: the name, a dotted line and the price on one line.
  if (!i.image_url) {
    return `
    <button class="dish plain ${i.available ? '' : 'off'}" data-id="${i.id}">
      <div class="dish-text">
        <div class="dish-line"><span class="dish-name">${name}</span><i class="lead" aria-hidden="true"></i>${priceHtml(i)}</div>
        ${desc}${dishMeta(i, false)}
      </div>
      ${add ? `<div class="dish-side">${add}</div>` : ''}
    </button>`;
  }
  return `
    <button class="dish ${i.available ? '' : 'off'}" data-id="${i.id}">
      <div class="dish-text">
        <div class="dish-name">${name}</div>
        ${desc}${dishMeta(i)}
      </div>
      <div class="dish-side">
        <img class="dish-photo${shownPhotos.has(i.image_url) ? ' ready' : ''}" src="${esc(i.image_url)}" alt="" loading="lazy" onload="kmPhoto(this)" onerror="this.remove()">
        ${add}
      </div>
    </button>`;
}

const sameLine = (l, id, note, options) => l.id === id && (l.note || '') === note
  && JSON.stringify(l.options || []) === JSON.stringify(options);

function addToCart(id, qty, note = '', options = []) {
  const line = S.cart.find((l) => sameLine(l, id, note, options));
  if (line) line.qty = Math.min(50, line.qty + qty);
  else S.cart.push({ id, qty, note, options });
  saveCart();
  renderBottom();
  if (S.tab === 'menu') { const y = window.scrollY; renderMenu(); window.scrollTo({ top: y }); }
  // A small sign that the dish went in: its button pops and the cart bar nods.
  $(`.dish[data-id="${id}"] .add`)?.classList.add('pop');
  const bar = $('#cartBar');
  bar.classList.remove('bump');
  void bar.offsetWidth;
  bar.classList.add('bump');
}

function quickAdd(id) {
  const i = itemById(id);
  if (!i?.available || !canOrder()) { if (i) openItem(id); return; }
  // Dishes with required choices open the detail sheet instead.
  if (i.options?.some((g) => g.required)) { openItem(id); return; }
  addToCart(id, 1);
  navigator.vibrate?.(15);
}

function optionGroups(i) {
  return (i.options || []).map((g, gi) => `
    <fieldset class="opt-group" data-g="${gi}">
      <legend><b>${esc(tr(g.name))}</b><span class="${g.required ? 'req' : ''}">${esc(g.required ? t('required') : t('optional'))}</span></legend>
      ${g.choices.map((c, ci) => `
        <label class="opt">
          <input type="${g.multi ? 'checkbox' : 'radio'}" name="g${gi}" value="${ci}">
          <span>${esc(tr(c.name))}</span>
          ${c.price_cents ? `<span class="opt-price">+${fmt(c.price_cents)}</span>` : ''}
        </label>`).join('')}
    </fieldset>`).join('');
}

const viewed = new Set();
function openItem(id) {
  const i = itemById(id);
  if (!i) return;
  if (MODE === 'table' && !viewed.has(id)) { viewed.add(id); api(`${API}/view`, { method: 'POST', body: { itemId: id } }).catch(() => {}); }
  let qty = 1;
  const { el, close } = sheet(`
    ${i.image_url ? `<div class="sheet-photo"><img src="${esc(i.image_url)}" alt="" onerror="this.parentNode.remove()"></div>` : ''}
    <div class="sheet-head"><h2>${esc(tr(i.name))}</h2><span class="price-lg">${priceHtml(i)}</span></div>
    ${tr(i.description) ? `<p class="muted" style="margin:0">${esc(tr(i.description))}</p>` : ''}
    ${dishMeta(i, false)}
    ${i.allergens.length ? `<p class="detail-row"><span>${esc(t('allergens'))}:</span> ${i.allergens.map((a) => esc(t(`allergen_${a}`))).join(', ')}</p>` : ''}
    ${i.available && canOrder() ? `
      ${optionGroups(i)}
      <label class="field" style="margin-top:1rem"><input class="input" id="inote" maxlength="200" placeholder="${esc(t('itemNote'))}"></label>
      <div class="sheet-actions">
        <div class="qty"><button id="minus" aria-label="-">${icon('minus', 16)}</button><span id="qv">1</span><button id="plus" aria-label="+">${icon('plus', 16)}</button></div>
        <button class="btn" id="addBtn"></button>
      </div>` : `<button class="btn secondary block" data-close style="margin-top:1rem">${esc(t('close'))}</button>`}
  `);
  if (!i.available || !canOrder()) return;
  const picks = () => $$('.opt-group', el).flatMap((fs) =>
    $$('input:checked', fs).map((inp) => [Number(fs.dataset.g), Number(inp.value)]));
  const missing = () => (i.options || []).some((g, gi) => g.required && !picks().some(([pg]) => pg === gi));
  const upd = () => {
    const unit = unitPrice({ id: i.id, options: picks() });
    $('#qv', el).textContent = qty;
    $('#addBtn', el).textContent = `${t('addToCart')} · ${fmt(unit * qty)}`;
    $('#addBtn', el).classList.toggle('dim', missing());
    $$('.opt-group', el).forEach((fs) => fs.classList.remove('invalid'));
  };
  el.addEventListener('change', upd);
  $('#minus', el).onclick = () => { qty = Math.max(1, qty - 1); upd(); };
  $('#plus', el).onclick = () => { qty = Math.min(50, qty + 1); upd(); };
  $('#addBtn', el).onclick = () => {
    if (missing()) {
      (i.options || []).forEach((g, gi) => {
        if (g.required && !picks().some(([pg]) => pg === gi)) $(`.opt-group[data-g="${gi}"]`, el).classList.add('invalid');
      });
      $('.opt-group.invalid', el)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast(t('chooseRequired'), 'err');
      return;
    }
    addToCart(i.id, qty, $('#inote', el).value.trim(), picks());
    close();
  };
  upd();
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------
// "You might also like": dishes the venue marked as suggestions, not already in the cart.
function suggestionsHtml() {
  const inCart = new Set(S.cart.map((l) => l.id));
  const list = S.data.items.filter((i) => i.tags.includes('suggest') && i.available && !inCart.has(i.id)).slice(0, 4);
  if (!list.length) return '';
  return `<div class="suggest"><div class="suggest-title">${esc(t('suggestions'))}</div><div class="suggest-row">
    ${list.map((i) => `<button class="suggest-card" data-suggest="${i.id}">
      ${i.image_url ? `<img src="${esc(i.image_url)}" alt="" onerror="this.remove()">` : ''}<b>${esc(tr(i.name))}</b><span>${i.included ? esc(t('included')) : fmt(i.price_cents)}</span>
      <i>${icon('plus', 14)}</i></button>`).join('')}</div></div>`;
}

// Pick-up orders placed from the public menu link: codes kept on this phone, statuses polled.
function savedPickups() { try { return JSON.parse(localStorage.getItem(PICKUP_KEY) || '[]'); } catch { return []; } }
async function loadPickups() {
  const codes = savedPickups().slice(-5);
  const orders = [];
  for (const code of codes) {
    try { orders.push({ ...(await api(`/api/public/pickup/${code}`)), note: '' }); } catch { /* expired */ }
  }
  onState({ orders, calls: [], bill: { total: 0, paid: 0, due: 0 } });
}

function openTakeaway(orderNote, done) {
  const min = S.data.takeaway?.minMinutes || 20;
  const slots = [];
  const start = new Date(Date.now() + min * 60_000);
  start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0);
  for (let i = 0; i < 16; i++) slots.push(new Date(start.getTime() + i * 15 * 60_000));
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${esc(t('orderTakeaway'))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
    <label class="field"><span>${esc(t('yourName'))}</span><input class="input" id="tn" autocomplete="name" maxlength="60"></label>
    <label class="field"><span>${esc(t('yourPhone'))}</span><input class="input" id="tp" type="tel" autocomplete="tel" maxlength="30"></label>
    <label class="field"><span>${esc(t('pickupTime'))}</span><select class="input" id="tt">
      <option value="">${esc(t('asap'))}</option>
      ${slots.map((d) => `<option value="${d.toISOString()}">${d.toLocaleTimeString(S.lang, hm(S.lang))}</option>`).join('')}</select></label>
    <button class="btn block" id="tsend">${esc(t('sendOrder'))}</button>`);
  try { $('#tn', el).value = localStorage.getItem('pickupName') || ''; $('#tp', el).value = localStorage.getItem('pickupPhone') || ''; } catch { /* ignore */ }
  $('#tsend', el).onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api(`${API}/orders`, { method: 'POST', body: {
        items: S.cart.map((l) => ({ id: l.id, qty: l.qty, note: l.note, options: l.options || [] })), note: orderNote, lang: S.lang,
        guestId: guestId(), name: $('#tn', el).value, phone: $('#tp', el).value, pickupAt: $('#tt', el).value,
      } });
      try {
        localStorage.setItem('pickupName', $('#tn', el).value); localStorage.setItem('pickupPhone', $('#tp', el).value);
        localStorage.setItem(PICKUP_KEY, JSON.stringify([...savedPickups(), r.code].slice(-10)));
      } catch { /* ignore */ }
      close(); done();
      toast(t('takeawaySent'), 'ok');
      await loadPickups();
      switchTab('order');
    } catch (err) {
      toast(err.code === 'bad_contact' ? `${t('yourName')} / ${t('yourPhone')}` : errorText(err), 'err');
      e.target.disabled = false;
    }
  };
}

function openCart() {
  const { el, close } = sheet('<div id="cartBody"></div>', {
    onClose: () => { if (S.tab === 'menu') { const y = window.scrollY; renderMenu(); window.scrollTo({ top: y }); } },
  });
  let orderNote = '';
  const render = () => {
    const total = S.cart.reduce((s, l) => s + unitPrice(l) * l.qty, 0);
    $('#cartBody', el).innerHTML = `
      <div class="sheet-head"><h2>${esc(t('yourCart'))}</h2><button class="icon-btn" data-close aria-label="${esc(t('close'))}">${icon('x', 18)}</button></div>
      <p class="muted small" style="margin:-.5rem 0 .3rem">${esc(spot())}</p>
      ${S.cart.length ? S.cart.map((l, idx) => {
        const i = itemById(l.id);
        const opts = optionText(i, l.options);
        return `<div class="cart-line">
          ${i.image_url ? `<img class="cart-thumb" src="${esc(i.image_url)}" alt="" onerror="this.remove()">` : ''}
          <div class="grow"><b>${esc(tr(i.name))}</b>${opts ? `<div class="note">${esc(opts)}</div>` : ''}${l.note ? `<div class="note">${esc(l.note)}</div>` : ''}
            <div class="muted small">${fmt(unitPrice(l) * l.qty)}</div></div>
          <div class="qty"><button data-dec="${idx}">${icon('minus', 15)}</button><span>${l.qty}</span><button data-inc="${idx}">${icon('plus', 15)}</button></div>
        </div>`;
      }).join('') : `<div class="empty"><p>${esc(t('emptyCart'))}</p></div>`}
      ${S.cart.length ? suggestionsHtml() : ''}
      ${S.cart.length ? `
        <label class="field" style="margin-top:1rem"><textarea class="input" id="onote" rows="2" maxlength="300" placeholder="${esc(t('orderNote'))}">${esc(orderNote)}</textarea></label>
        <div class="total-row"><span>${esc(t('total'))}</span><span>${fmt(total)}</span></div>
        <button class="btn block" id="send">${esc(t('sendOrder'))}</button>
        <p class="muted small" style="text-align:center;margin-bottom:0">${esc(t('allergyNotice'))}</p>` : ''}
    `;
    $('#onote', el)?.addEventListener('input', (e) => { orderNote = e.target.value; });
    $$('[data-suggest]', el).forEach((b) => b.onclick = () => {
      const id = Number(b.dataset.suggest);
      if (itemById(id)?.options?.some((g) => g.required)) { close(); openItem(id); return; }
      addToCart(id, 1); render();
    });
    $$('[data-dec]', el).forEach((b) => b.onclick = () => {
      const l = S.cart[b.dataset.dec]; l.qty -= 1;
      if (l.qty <= 0) S.cart.splice(b.dataset.dec, 1);
      saveCart(); renderBottom(); render();
    });
    $$('[data-inc]', el).forEach((b) => b.onclick = () => {
      const l = S.cart[b.dataset.inc]; l.qty = Math.min(50, l.qty + 1); saveCart(); renderBottom(); render();
    });
    $('#send', el)?.addEventListener('click', async (e) => {
      if (MODE === 'menu') {
        openTakeaway(orderNote, () => { S.cart = []; saveCart(); renderBottom(); close(); });
        return;
      }
      e.target.disabled = true;
      try {
        await api(`${API}/orders`, {
          method: 'POST',
          body: { items: S.cart.map((l) => ({ id: l.id, qty: l.qty, note: l.note, options: l.options || [] })), note: orderNote, lang: S.lang, guestId: guestId() },
        });
        S.cart = [];
        saveCart();
        close();
        toast(S.data.requireApproval === false ? t('orderSent') : t('orderSentApproval'), 'ok');
        switchTab('order');
      } catch (err) {
        toast(errorText(err), 'err');
        e.target.disabled = false;
        if (err.code === 'item_unavailable' || err.code === 'bad_option' || err.code === 'option_required') refreshMenu();
      }
    });
  };
  render();
}

// ---------------------------------------------------------------------------
// Orders & bill
// ---------------------------------------------------------------------------
const STEPS = ['pending', 'accepted', 'preparing', 'ready', 'served'];
const clock = (iso) => new Date(iso).toLocaleTimeString(S.lang, hm(S.lang));

function renderOrder() {
  const { orders, bill } = S.state;
  const head = `<h1 class="page-title">${esc(t('myOrder'))}</h1><p class="muted small" style="margin:0">${esc(S.data.restaurant.name)} · ${esc(spot())}</p>${serviceRow()}<div id="loyBox"></div>`;
  setTimeout(() => { bindFeedback(); showLoyalty('#loyBox'); });
  if (!orders.length) {
    $('#app').innerHTML = `${head}${receiptCard()}<div class="empty"><p>${esc(t('noOrders'))}</p>
      <button class="btn" id="goMenu">${esc(t('menu'))}</button></div>`;
    $('#goMenu').onclick = () => switchTab('menu');
    return;
  }
  // Orders still waiting for the staff are not on the bill yet, but the guest sees them in the total.
  const waiting = orders.filter((o) => o.status === 'pending').reduce((sum, o) => sum + o.items.reduce((x, i) => x + i.price * i.qty, 0), 0);
  $('#app').innerHTML = `
    ${head}
    ${[...orders].reverse().map((o) => {
      const step = STEPS.indexOf(o.status);
      return `<div class="order-block">
        <div class="order-head"><b>${esc(t('order'))} #${o.id} <span class="muted small nowrap" style="font-weight:400">· ${clock(o.createdAt)}</span></b>
          <span class="status s-${o.status}">${esc(t(`status_${o.status}`))}</span></div>
        ${o.status !== 'rejected' ? `<div class="progress">${STEPS.map((_, i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>` : ''}
        ${o.etaAt && ['accepted', 'preparing'].includes(o.status) && new Date(o.etaAt) > Date.now()
          ? `<p class="eta">${icon('clock', 14)} ${esc(tf('readyIn', { n: Math.max(1, Math.round((new Date(o.etaAt) - Date.now()) / 60000)) }))}</p>` : ''}
        ${o.items.map((i) => `<div class="line"><span>${i.qty} × ${esc(tr(i.name))}${(i.options || []).length ? `<br><span class="muted small">${esc(i.options.map((x) => tr(x.choice)).join(', '))}</span>` : ''}${i.note ? `<br><span class="muted small">${esc(i.note)}</span>` : ''}</span>
          <span>${fmt(i.price * i.qty)}</span></div>`).join('')}
        ${o.note ? `<p class="muted small" style="margin:.4rem 0 0">${esc(o.note)}</p>` : ''}
      </div>`;
    }).join('')}
    <div class="bill">
      ${MODE === 'menu' ? '' : `<div class="total-row" style="margin:0"><span>${esc(t('total'))}</span><span>${fmt(bill.total + waiting)}</span></div>`}
      ${MODE !== 'menu' && waiting ? `<div class="line muted"><span>${esc(t('status_pending'))}</span><span>${fmt(waiting)}</span></div>` : ''}
      ${bill.paid ? `<div class="line"><span>${esc(t('paidLabel'))}</span><span>− ${fmt(bill.paid)}</span></div>
        <div class="line"><b>${esc(t('due'))}</b><b>${fmt(bill.due)}</b></div>` : ''}
      ${bill.total > 0 && bill.due === 0 ? `<p class="paid-note">${icon('check', 16)} ${esc(t('paid'))}</p>` : ''}
      <div class="bill-actions">
        <button class="btn secondary" id="more">${esc(t('orderMore'))}</button>
        ${bill.due > 0 ? `<button class="btn" id="payBtn">${esc(t('requestBill'))}</button>` : ''}
      </div>
    </div>`;
  $('#more').onclick = () => switchTab('menu');
  $('#payBtn')?.addEventListener('click', openBill);
}

async function callWaiter() {
  if (S.state.calls.some((c) => c.type === 'waiter')) { toast(t('waiterCalled')); return; }
  try {
    await api(`${API}/calls`, { method: 'POST', body: { type: 'waiter' } });
    toast(t('waiterCalled'), 'ok');
  } catch (e) { toast(errorText(e), 'err'); }
}

function openBill() {
  const { bill } = S.state;
  const pay = S.data.payments || {};
  const online = pay.provider && pay.provider !== 'off' && bill.due > 0;
  const room = pay.roomCharge && bill.due > 0;
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${esc(t('yourBill'))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
    ${bill.total ? `<div class="total-row" style="margin-top:0"><span>${esc(t('due'))}</span><span>${fmt(bill.due)}</span></div>` : ''}
    ${online ? `<button class="btn block" id="payOnline">${icon('card', 18)} ${esc(t('payNow'))}</button>` : ''}
    ${room ? `<button class="btn secondary block" id="payRoom" style="margin-top:.5rem">${icon('bed', 18)} ${esc(t('payRoom'))}</button>` : ''}
    <p class="muted" style="margin-top:1rem">${esc(t('howPay'))}</p>
    <div class="pay-options">
      <button class="pay-option" data-m="cash">${icon('cash', 20)}${esc(t('payCash'))}</button>
      <button class="pay-option" data-m="card">${icon('card', 20)}${esc(t('payCard'))}</button>
    </div>
  `);
  $('#payOnline', el)?.addEventListener('click', () => { close(); openPay(); });
  $('#payRoom', el)?.addEventListener('click', async () => {
    try {
      await api(`${API}/pay`, { method: 'POST', body: { method: 'room', guestId: guestId() } });
      close(); toast(t('roomCharged'), 'ok');
    } catch (e) { toast(errorText(e), 'err'); }
  });
  $$('.pay-option', el).forEach((b) => b.onclick = async () => {
    try {
      await api(`${API}/calls`, { method: 'POST', body: { type: 'bill', paymentMethod: b.dataset.m } });
      close();
      toast(t('billRequested'), 'ok');
    } catch (e) { toast(errorText(e), 'err'); }
  });
}

// Pay from the phone: whole bill, only my dishes, or an equal share; with an optional tip.
function openPay() {
  const pay = S.data.payments || {};
  // Only approved orders are on the bill.
  const lines = S.state.orders.filter((o) => o.status !== 'rejected' && o.status !== 'pending').flatMap((o) => o.items)
    .map((i) => ({ ...i, left: i.qty - (i.paidQty || 0) })).filter((i) => i.left > 0);
  const st = { mode: 'all', picks: new Map(), people: 2, tip: 0 };
  const { el, close } = sheet('<div id="payBody"></div>');
  const amount = () => {
    const { bill } = S.state;
    if (st.mode === 'items') return Math.min([...st.picks].reduce((s, [id, n]) => s + n * lines.find((l) => l.id === id).price, 0), bill.due);
    if (st.mode === 'share') return Math.min(Math.ceil(bill.total / st.people), bill.due);
    return bill.due;
  };
  const draw = () => {
    const a = amount();
    const tip = Math.min(Math.round(a * st.tip / 100), Math.round(a / 2));
    $('#payBody', el).innerHTML = `
      <div class="sheet-head"><h2>${esc(t('payNow'))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      <div class="seg pay-seg">
        <button data-mode="all" class="${st.mode === 'all' ? 'active' : ''}">${esc(t('payWhole'))}</button>
        <button data-mode="items" class="${st.mode === 'items' ? 'active' : ''}">${esc(t('payMine'))}</button>
        <button data-mode="share" class="${st.mode === 'share' ? 'active' : ''}">${esc(t('paySplit'))}</button>
      </div>
      ${st.mode === 'items' ? `<div class="pay-lines">${lines.map((l) => `<div class="pay-line">
        <span>${esc(tr(l.name))}<small>${fmt(l.price)}</small></span>
        <div class="qty"><button data-dec="${l.id}">${icon('minus', 14)}</button><span>${st.picks.get(l.id) || 0}/${l.left}</span><button data-inc="${l.id}">${icon('plus', 14)}</button></div>
      </div>`).join('')}</div>` : ''}
      ${st.mode === 'share' ? `<div class="pay-people"><span>${esc(t('people'))}</span>
        <div class="qty"><button data-pp="-1">${icon('minus', 14)}</button><span>${st.people}</span><button data-pp="1">${icon('plus', 14)}</button></div></div>` : ''}
      ${(pay.tips || []).length ? `<div class="pay-tip"><span>${esc(t('tip'))}</span><div class="chips">
        ${pay.tips.map((p) => `<button class="chip ${st.tip === p ? 'active' : ''}" data-tip="${p}">${p ? `${p}%` : esc(t('noTip'))}</button>`).join('')}</div></div>` : ''}
      <div class="total-row"><span>${esc(t('toPay'))}</span><span>${fmt(a + tip)}</span></div>
      <button class="btn block" id="doPay" ${a > 0 ? '' : 'disabled'}>${esc(t('payNow'))} · ${fmt(a + tip)}</button>
      ${pay.provider === 'demo' ? `<p class="demo-note">${esc(t('paymentDemoNote'))}</p>` : ''}`;
    $$('[data-mode]', el).forEach((b) => b.onclick = () => { st.mode = b.dataset.mode; draw(); });
    $$('[data-inc]', el).forEach((b) => b.onclick = () => {
      const l = lines.find((x) => x.id === Number(b.dataset.inc));
      st.picks.set(l.id, Math.min(l.left, (st.picks.get(l.id) || 0) + 1)); draw();
    });
    $$('[data-dec]', el).forEach((b) => b.onclick = () => {
      const id = Number(b.dataset.dec); const n = (st.picks.get(id) || 0) - 1;
      if (n > 0) st.picks.set(id, n); else st.picks.delete(id); draw();
    });
    $$('[data-pp]', el).forEach((b) => b.onclick = () => { st.people = Math.min(30, Math.max(2, st.people + Number(b.dataset.pp))); draw(); });
    $$('[data-tip]', el).forEach((b) => b.onclick = () => { st.tip = Number(b.dataset.tip); draw(); });
    $('#doPay', el).onclick = async (e) => {
      e.target.disabled = true;
      try {
        const r = await api(`${API}/pay`, { method: 'POST', body: {
          mode: st.mode, items: [...st.picks], people: st.people, tipPercent: st.tip, guestId: guestId(), lang: S.lang,
        } });
        if (r.url) { location.href = r.url; return; }
        close(); toast(t('paymentOk'), 'ok');
      } catch (err) { toast(errorText(err), 'err'); e.target.disabled = false; }
    };
  };
  draw();
}

// ---------------------------------------------------------------------------
// Start screen: what guests see first after scanning the QR
// ---------------------------------------------------------------------------
const HOME_KEY = `home:${token}`;
const homeOn = () => S.data.welcome?.enabled !== false && !!S.data.welcome;
function seenHome() { try { return sessionStorage.getItem(HOME_KEY) === '1'; } catch { return false; } }
function markHomeSeen() { try { sessionStorage.setItem(HOME_KEY, '1'); } catch { /* private mode */ } }
const mapsLink = (r) => r.mapsUrl || (r.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.address)}` : '');

function renderHome() {
  const r = S.data.restaurant;
  const w = S.data.welcome || {};
  const show = (k) => !(w.hide || []).includes(k);
  const tiles = [];
  const tile = (act, ic, title, sub, extra = '') => tiles.push(`<button class="tile ${extra}" data-act="${act}"><span class="ti">${icon(ic, 21)}</span>
    <b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`);
  const link = (href, ic, title, sub, attrs = 'target="_blank" rel="noopener"') => tiles.push(`<a class="tile" href="${esc(href)}" ${attrs}><span class="ti">${icon(ic, 21)}</span>
    <b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</a>`);
  if (MODE === 'table' && canCall()) {
    const waiterOpen = S.state.calls.some((c) => c.type === 'waiter');
    const billOpen = S.state.calls.some((c) => c.type === 'bill');
    if (show('call')) tile('call', waiterOpen ? 'check' : 'bell', waiterOpen ? t('waiterOnWay') : (S.data.table.kind === 'table' ? t('tileCall') : t('callService')), waiterOpen ? '' : t('tileCallSub'), waiterOpen ? 'on' : '');
    const payOnline = S.data.payments?.provider && S.data.payments.provider !== 'off';
    if (show('bill')) tile('bill', billOpen ? 'check' : 'receipt', t('tileBill'), billOpen ? t('billRequested') : (payOnline ? t('tileBillPay') : t('tileBillAsk')), billOpen ? 'on' : '');
  }
  if (show('order') && canOrder() && S.state.orders.length) tile('orders', 'clock', t('tileOrders'), t('tileOrdersSub'));
  // From a table: the pick-up menu. On the menu link itself the big button already leads to pick-up orders.
  if (show('takeaway') && MODE === 'table' && S.data.takeawayUrl) link(S.data.takeawayUrl, 'bag', t('tileTakeaway'), t('tileTakeawaySub'), '');
  if (show('review') && canRate()) tile('review', 'star', t('tileReview'), t('tileReviewSub'));
  else if (show('review') && r.reviewUrl) link(r.reviewUrl, 'star', t('tileReview'), t('tileReviewSub'));
  if (show('wifi') && r.wifiName) tile('wifi', 'wifi', t('wifi'), t('tileWifiSub'));
  if (show('loyalty') && MODE === 'table' && S.data.loyalty) tile('loyalty', 'gift', t('loyaltyCard'), t('tileLoyaltySub'));
  // The venue's own booking page when it takes reservations here (same tab), else its booking link elsewhere.
  if (show('booking') && S.data.bookingPage) link(S.data.bookingPage, 'calendar', t('tileBooking'), t('tileBookingSub'), '');
  else if (show('booking') && r.bookingUrl) link(r.bookingUrl, 'calendar', t('tileBooking'), t('tileBookingSub'));
  if (show('delivery') && r.deliveryUrl) link(r.deliveryUrl, 'truck', t('tileDelivery'), t('tileDeliverySub'));
  if (show('directions') && mapsLink(r)) link(mapsLink(r), 'navigation', t('tileDirections'), t('tileDirectionsSub'));
  if (show('phone') && r.phone) link(`tel:${r.phone.replace(/[^\d+]/g, '')}`, 'phone', t('phone'), t('tilePhoneSub'), '');
  if (show('website') && r.website) link(r.website, 'globe', t('tileWebsite'), t('tileWebsiteSub'));
  for (const l of w.links || []) link(l.url, 'link', l.label, '');
  if (show('info')) tile('info', 'info', t('info'), t('tileInfoSub'));
  const socials = show('social') ? [['instagram', r.instagram], ['facebook', r.facebook], ['tiktok', r.tiktok]].filter(([, u]) => u) : [];
  const langs = S.data.languages;
  const ann = S.data.announcement;
  const hh = S.data.happyHour;
  $('#app').innerHTML = `<div class="home">
    ${venueHeader({ service: false })}
    ${tr(w.message) ? `<p class="home-msg">${esc(tr(w.message))}</p>` : ''}
    ${langs.length > 1 ? `<div class="lang-pick"><div class="lang-pick-title">${icon('languages', 16)} ${esc(t('chooseLanguage'))}</div>
      <div class="lang-chips">${langs.map((l) => `<button class="lang-chip ${l === S.lang ? 'active' : ''}" data-hl="${l}" lang="${l}">
        <b>${LANGUAGES[l].short}</b>${esc(LANGUAGES[l].name)}</button>`).join('')}</div></div>` : ''}
    <button class="start-btn" data-act="menu"><span class="ti">${icon('book', 24)}</span>
      <span class="grow"><b>${esc(canOrder() ? t('menuAndOrder') : t('viewMenu'))}</b>
      <small>${esc(canOrder() ? (MODE === 'menu' ? t('orderPickupSub') : t('orderFromPhone')) : t('menuSub'))}</small></span>${icon('right', 22)}</button>
    ${ann ? `<button class="announce" data-act="announce">${ann.itemId && itemById(ann.itemId)?.image_url ? `<img src="${esc(itemById(ann.itemId).image_url)}" alt="" onerror="this.remove()">` : ''}
      <span>${esc(tr(ann.text) || tr(itemById(ann.itemId)?.name || {}))}</span>${icon('chevron', 16)}</button>` : ''}
    ${hh ? `<div class="happy-bar">${icon('clock', 15)}<b>${esc(tr(hh.label) || t('happyHour'))}</b>${hh.to ? `<span>${esc(tf('happyUntil', { t: hh.to }))}</span>` : ''}</div>` : ''}
    ${tiles.length ? `<h2 class="home-title">${esc(t('howHelp'))}</h2><div class="tiles">${tiles.join('')}</div>` : ''}
    ${socials.length ? `<div class="socials"><span>${esc(t('followUs'))}</span><div>${socials.map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener" aria-label="${k}">${icon(k, 20)}</a>`).join('')}</div></div>` : ''}
    ${menuNotices()}
  </div>`;
  $$('[data-hl]').forEach((b) => b.onclick = () => {
    S.lang = b.dataset.hl;
    try { localStorage.setItem(LANG_KEY, S.lang); } catch { /* ignore */ }
    renderAll(true);
  });
  $$('[data-act]').forEach((b) => b.onclick = () => {
    const act = b.dataset.act;
    if (act === 'menu') switchTab('menu');
    else if (act === 'orders') switchTab('order');
    else if (act === 'info') switchTab('info');
    else if (act === 'call') callWaiter();
    else if (act === 'bill') openBill();
    else if (act === 'review') openReview();
    else if (act === 'wifi') openWifi();
    else if (act === 'loyalty') openLoyalty();
    else if (act === 'announce') { switchTab('menu'); if (ann?.itemId && itemById(ann.itemId)) openItem(ann.itemId); }
  });
}

function openWifi() {
  const r = S.data.restaurant;
  const { el } = sheet(`
    <div class="sheet-head"><h2>${icon('wifi', 22)} Wi-Fi</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
    <p>${esc(t('network'))}: <b>${esc(r.wifiName)}</b></p>
    ${r.wifiPassword ? `<p>${esc(t('password'))}: <span class="wifi-pass">${esc(r.wifiPassword)}</span>
      <button class="link-btn" id="copyWifi">${esc(t('copy'))}</button></p>` : ''}
    <div class="wifi-qr big"><img src="${API}/wifi.svg" alt="Wi-Fi QR"><span class="muted small">${esc(t('wifiScan'))}</span></div>`);
  $('#copyWifi', el)?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(r.wifiPassword); toast(t('copied'), 'ok'); } catch { /* ignore */ }
  });
}

async function openLoyalty() {
  const html = await loyaltyCard();
  sheet(`<div class="sheet-head"><h2>${esc(t('loyaltyCard'))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
    ${html || `<p class="muted">${esc(t('tileLoyaltySub'))}</p>`}`);
}

// Rating the venue from the menu or the start screen: 4-5 stars lead to the Google review, 1-3 stay private with a comment.
const RATED_KEY = `rated:${token}`;
const canRate = () => S.data.feedback !== false;
function openReview() {
  const { el } = sheet('<div class="sheet-head"><h2>' + esc(t('tileReview')) + '</h2><button class="icon-btn" data-close>' + icon('x', 18) + '</button></div><div class="review-card in-sheet"></div>');
  mountReview($('.review-card', el));
}
function mountReview(box) {
  if (!box) return;
  const r = S.data.restaurant;
  let done = null;
  try { done = localStorage.getItem(RATED_KEY); } catch { /* ignore */ }
  const googleBtn = (url) => `<a class="btn block" href="${esc(url)}" target="_blank" rel="noopener">${icon('star', 16)} ${esc(t('writeReview'))}</a>`;
  if (done) {
    box.innerHTML = done.startsWith('http') ? `<p>${esc(t('rateGoogle'))}</p>${googleBtn(done)}` : `<p class="muted">${esc(t('rateThanks'))}</p>`;
    return;
  }
  box.innerHTML = `<b>${esc(t('reviewAsk'))}</b>
    <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" aria-label="${n}">${icon('star', 30)}</button>`).join('')}</div>
    <div class="more" hidden><textarea class="input" rows="3" maxlength="1000" placeholder="${esc(t('commentPh'))}"></textarea>
      <button class="btn block send" style="margin-top:.5rem">${esc(t('send'))}</button></div>`;
  let rating = 0;
  const send = async () => {
    let url = '';
    try {
      const res = await api(`${API}/feedback`, { method: 'POST', body: { rating, comment: $('textarea', box)?.value || '', lang: S.lang, guestId: guestId() } });
      url = res.reviewUrl || '';
    } catch (e) {
      if (e.code !== 'too_many_requests') { toast(errorText(e), 'err'); return; }
      url = rating >= 4 ? r.reviewUrl || '' : '';
    }
    try { localStorage.setItem(RATED_KEY, url || '1'); } catch { /* ignore */ }
    box.innerHTML = url ? `<p><b>${esc(t('rateThanks'))}</b><br>${esc(t('rateGoogle'))}</p>${googleBtn(url)}` : `<p><b>${esc(t('rateThanks'))}</b></p>`;
  };
  $$('[data-star]', box).forEach((b) => b.onclick = () => {
    rating = Number(b.dataset.star);
    $$('[data-star]', box).forEach((x) => x.classList.toggle('on', Number(x.dataset.star) <= rating));
    if (rating >= 4) send(); else { $('.more', box).hidden = false; $('textarea', box).focus(); }
  });
  $('.send', box).onclick = (e) => { e.target.disabled = true; send(); };
}

// ---------------------------------------------------------------------------
// Info
// ---------------------------------------------------------------------------
function renderInfo() {
  const r = S.data.restaurant;
  const row = (ic, title, body) => `<div class="info-row">${icon(ic, 20)}<div><h3>${esc(title)}</h3>${body}</div></div>`;
  $('#app').innerHTML = `
    ${venueHeader()}
    <div id="loyInfo"></div>
    <div class="info-list">
      ${tr(r.hours) ? row('clock', t('hours'), `<p>${esc(tr(r.hours))}</p>`) : ''}
      ${r.wifiName ? row('wifi', t('wifi'), `<p>${esc(t('network'))}: <b>${esc(r.wifiName)}</b></p>
        ${r.wifiPassword ? `<p>${esc(t('password'))}: <span class="wifi-pass">${esc(r.wifiPassword)}</span>
        <button class="link-btn" id="copyWifi">${esc(t('copy'))}</button></p>` : ''}
        <div class="wifi-qr"><img src="${API}/wifi.svg" alt="Wi-Fi QR" loading="lazy"><span class="muted small">${esc(t('wifiScan'))}</span></div>`) : ''}
      ${r.address ? row('pin', t('address'), `<p>${esc(r.address)}</p>${r.mapsUrl ? `<a href="${esc(r.mapsUrl)}" target="_blank" rel="noopener">${esc(t('openMaps'))}</a>` : ''}`) : ''}
      ${r.phone ? row('phone', t('phone'), `<p><a href="tel:${esc(r.phone.replace(/\s/g, ''))}">${esc(r.phone)}</a></p>`) : ''}
      ${r.instagram ? row('instagram', 'Instagram', `<p><a href="${esc(r.instagram)}" target="_blank" rel="noopener">${esc(r.instagram.replace(/^https?:\/\/(www\.)?/, ''))}</a></p>`) : ''}
      ${r.reviewUrl ? row('star', t('leaveReview'), `<p><a href="${esc(r.reviewUrl)}" target="_blank" rel="noopener">Google / TripAdvisor</a></p>`) : ''}
      ${row('alert', t('allergens'), `<p class="muted">${esc(t('allergyNotice'))}</p>`)}
    </div>
    ${canRate() ? '<div class="review-card" id="infoReview"></div>' : ''}
    ${menuNotices()}
  `;
  mountReview($('#infoReview'));
  showLoyalty('#loyInfo');
  $('#copyWifi')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(r.wifiPassword); toast(t('copied'), 'ok'); } catch { /* ignore */ }
  });
}

// ---------------------------------------------------------------------------
// Language
// ---------------------------------------------------------------------------
function openLanguages() {
  const { el, close } = sheet(`
    <div class="sheet-head"><h2>${esc(t('language'))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
    <div class="langs">${S.data.languages.map((l) => `
      <button class="lang-opt ${l === S.lang ? 'active' : ''}" data-l="${l}">${esc(LANGUAGES[l].name)}<span class="code">${LANGUAGES[l].short}</span></button>`).join('')}
    </div>`);
  $$('.lang-opt', el).forEach((b) => b.onclick = () => {
    S.lang = b.dataset.l;
    try { localStorage.setItem(LANG_KEY, S.lang); } catch { /* ignore */ }
    close();
    renderAll(true);
  });
}

boot();
