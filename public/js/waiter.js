import { $, $$, esc, api, toast, sheet, beep, timeAgo, euro, L10N, hm } from './util.js';
import { icon } from './icons.js';
import { requireLogin, topBar, liveStaff, LANG_CODES, itemName, optionNames, spotName, KIND } from './staff.js';
import { pushState, enablePush, renewPush, disablePush } from './push.js';

const me = await requireLogin(['waiter']);
if (me) start();

const STATUS = {
  pending: ['Προς έγκριση', 'amber'], accepted: ['Στην κουζίνα', ''], preparing: ['Ετοιμάζεται', ''],
  ready: ['Έτοιμη', 'green'], served: ['Σερβιρίστηκε', 'gray'], rejected: ['Απορρίφθηκε', 'red'],
};
// Server codes shown in Greek on the staff screens.
const ERRORS = {
  item_unavailable: 'Κάποιο πιάτο δεν είναι πια διαθέσιμο (εξαντλήθηκε ή δεν σερβίρεται αυτή την ώρα)',
  option_required: 'Λείπει μια υποχρεωτική επιλογή', bad_option: 'Μη έγκυρη επιλογή', empty_order: 'Προσθέστε τουλάχιστον ένα πιάτο',
  bad_quantity: 'Μη έγκυρη ποσότητα', unknown_item: 'Το πιάτο δεν υπάρχει πια στο μενού',
};
const errText = (e) => ERRORS[e.message] || e.message;

function start() {
  const bar = topBar(me, 'waiter', 'Σερβιτόρος');
  let data = null;
  let known = null;
  // A waiter with zones sees only their own tables by default; "all" shows the whole venue.
  const myZones = me.member?.zones || [];
  let onlyMine = myZones.length > 0;
  if (myZones.length) {
    const zb = document.createElement('button');
    zb.className = 'zone-toggle';
    const draw = () => { zb.innerHTML = `${icon('pin', 16)}<span>${onlyMine ? `Ζώνες: ${esc(myZones.join(', '))}` : 'Όλες οι ζώνες'}</span>`; };
    zb.onclick = () => { onlyMine = !onlyMine; draw(); render(); };
    draw();
    document.querySelector('#soundBtn').before(zb);
  }
  const inZone = (zone) => !onlyMine || myZones.includes(zone || '');
  setupPush();

  async function load(evt) {
    try { data = await api('/api/staff/overview'); } catch { return; }
    const alertIds = new Set([
      ...data.calls.map((c) => `c${c.id}${c.paymentMethod}`),
      ...data.orders.filter((o) => o.status === 'pending' || o.status === 'ready').map((o) => `o${o.id}${o.status}`),
    ]);
    if (known && [...alertIds].some((id) => !known.has(id))) {
      if (bar.soundEnabled()) beep(3);
      navigator.vibrate?.([200, 100, 200]);
      if (evt === 'call:new') toast('Νέα κλήση πελάτη', 'err');
      if (evt === 'order:new') toast('Νέα παραγγελία', 'ok');
    }
    if (evt === 'table:paid') toast('Ένας λογαριασμός εξοφλήθηκε online', 'ok');
    known = alertIds;
    render();
  }

  const act = async (fn, okMsg) => {
    try { await fn(); if (okMsg) toast(okMsg, 'ok'); await load(); return true; } catch (e) { toast(errText(e), 'err'); return false; }
  };
  const setStatus = (id, status) => act(() => api(`/api/staff/orders/${id}/status`, { method: 'POST', body: { status } }));

  function orderPanel(o, buttons, { fix = false } = {}) {
    const cls = o.status === 'pending' ? 'warn' : o.status === 'ready' ? 'good' : '';
    const voided = o.voids?.length ? o.voids.map((v) => `${v.qty}× ${itemName(v.name)}`).join(', ') : '';
    return `<div class="panel ${cls}">
      <div class="panel-head"><span class="tbl">${esc(spotName(o.tableKind, o.tableLabel))}${o.customer ? ` · ${esc(o.customer.name)}` : ''}</span>
        <span class="meta">#${o.id} · ${o.takenBy ? `${esc(o.takenBy)}` : `<span class="lang">${LANG_CODES[o.lang] || ''}</span> QR`} · ${timeAgo(o.createdAt)}</span></div>
      ${o.items.map((i) => `<div class="oline"><span><b>${i.qty}×</b> ${esc(itemName(i.name))}${optionNames(i) ? `<span class="iopt">${esc(optionNames(i))}</span>` : ''}${i.note ? `<span class="inote">${esc(i.note)}</span>` : ''}</span>
        <span class="muted">${euro(i.qty * i.price)}</span></div>`).join('')}
      ${o.note ? `<div class="onote">${esc(o.note)}</div>` : ''}
      ${voided ? `<div class="voided">Αφαιρέθηκαν: ${esc(voided)}</div>` : ''}
      ${o.loyaltyReward ? `<div class="loyal-note">Κάρτα πιστότητας: δικαιούται <b>${esc(o.loyaltyReward.el || o.loyaltyReward.en || 'δώρο')}</b>
        <button class="btn secondary sm" data-redeem="${o.id}">Δόθηκε</button></div>` : ''}
      ${o.customer ? `<div class="onote">Παραλαβή${o.customer.pickupAt ? ` στις ${new Date(o.customer.pickupAt).toLocaleTimeString(L10N.locale, hm())}` : ' το συντομότερο'}
        · <a href="tel:${esc(o.customer.phone)}">${esc(o.customer.phone)}</a></div>` : ''}
      <div class="panel-foot"><span class="badge ${STATUS[o.status][1]}">${STATUS[o.status][0]}</span>
        <span class="foot-right">${fix && o.status !== 'rejected' ? `<button class="linklike" data-fix="${o.id}">Διόρθωση</button>` : ''}
          <a class="print-link" href="/staff/print/order/${o.id}" target="_blank">Δελτίο</a><b>${euro(o.total)}</b></span></div>
      ${o.status === 'pending' && fix ? '<p class="muted small" style="margin:.4rem 0 0">Δεν χρεώνεται μέχρι να εγκριθεί.</p>' : ''}
      ${buttons ? `<div class="row">${buttons}</div>` : ''}
    </div>`;
  }

  // Pick-up order handed over: choose how it was paid; it gets its own receipt.
  function handover(id) {
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>Παράδοση παραγγελίας #${id}</h2><button class="icon-btn" data-close>${icon('x')}</button></div>
      <div class="seg">${[['cash', 'Μετρητά'], ['card', 'Κάρτα'], ['online', 'Online']].map(([k, l], i) => `<button type="button" data-m="${k}" class="${i ? '' : 'active'}">${l}</button>`).join('')}</div>
      <label class="field"><span>Αρ. νόμιμης απόδειξης / ΜΑΡΚ (προαιρετικό)</span><input class="input" id="fr"></label>
      <button class="btn block" id="ok">Παραδόθηκε</button>`);
    $$('[data-m]', el).forEach((b) => b.onclick = () => $$('[data-m]', el).forEach((x) => x.classList.toggle('active', x === b)));
    $('#ok', el).onclick = () => act(async () => {
      const r = await api(`/api/staff/orders/${id}/handover`, { method: 'POST', body: { paymentMethod: $('[data-m].active', el).dataset.m, fiscalRef: $('#fr', el).value } });
      close();
      if (r.receipt) window.open(`/staff/print/receipt/${r.receipt.id}`, '_blank');
    }, 'Η παραγγελία παραδόθηκε');
  }

  function render() {
    const calls = data.calls.filter((c) => inZone(c.tableZone));
    const orders = data.orders.filter((o) => o.channel === 'takeaway' || inZone(o.tableZone));
    const tables = data.tables.filter((t) => inZone(t.zone));
    const pending = orders.filter((o) => o.status === 'pending');
    const ready = orders.filter((o) => o.status === 'ready');
    const inKitchen = orders.filter((o) => o.status === 'accepted' || o.status === 'preparing');
    const waitingAt = new Set(pending.map((o) => o.tableId));
    const jump = (id, label, n, hot) => `<a href="#${id}" class="chip ${hot && n ? 'hot' : ''}">${label}${n != null ? ` <b>${n}</b>` : ''}</a>`;

    $('#app').innerHTML = `
      <nav class="jump">${jump('s-calls', 'Κλήσεις', calls.length, true)}${data.requireApproval ? jump('s-pending', 'Έγκριση', pending.length, true) : ''}
        ${jump('s-ready', 'Έτοιμα', ready.length, true)}${jump('s-kitchen', 'Κουζίνα', inKitchen.length)}${jump('s-tables', 'Θέσεις')}</nav>
      <div class="grid">
        <section class="col">
          <h2 id="s-calls">Κλήσεις <span class="n">${calls.length}</span></h2>
          ${calls.length ? calls.map((c) => `<div class="panel alert">
            <div class="panel-head"><span class="tbl">${esc(spotName(c.tableKind, c.tableLabel))}</span><span class="meta">${timeAgo(c.createdAt)}</span></div>
            <div class="call-what">${c.type === 'bill'
              ? `Ζητά λογαριασμό${c.paymentMethod ? ` · ${c.paymentMethod === 'card' ? 'Κάρτα' : 'Μετρητά'}` : ''}`
              : 'Ζητά εξυπηρέτηση'}</div>
            <div class="row">
              ${c.type === 'bill' ? `<button class="btn secondary sm" data-table="${c.tableId}">Λογαριασμός</button>` : ''}
              <button class="btn sm" data-call="${c.id}">Εξυπηρετήθηκε</button>
            </div></div>`).join('') : '<div class="nothing">Καμία κλήση</div>'}

          <h2 class="mt" id="s-pending">Προς έγκριση <span class="n">${pending.length}</span></h2>
          ${data.requireApproval ? '' : '<div class="nothing">Η έγκριση είναι απενεργοποιημένη. Οι παραγγελίες πηγαίνουν απευθείας στην κουζίνα.</div>'}
          ${pending.length ? pending.map((o) => orderPanel(o, `
            <button class="btn danger sm" data-status="rejected" data-id="${o.id}">Απόρριψη</button>
            <button class="btn success sm" data-status="accepted" data-id="${o.id}">Έγκριση</button>`)).join('')
            : data.requireApproval ? '<div class="nothing">Δεν υπάρχουν νέες παραγγελίες</div>' : ''}
        </section>

        <section class="col">
          <h2 id="s-ready">Έτοιμα για σερβίρισμα <span class="n">${ready.length}</span></h2>
          ${ready.length ? ready.map((o) => orderPanel(o, o.channel === 'takeaway'
            ? `<button class="btn success sm" data-handover="${o.id}">Παράδοση και πληρωμή</button>`
            : `<button class="btn success sm" data-status="served" data-id="${o.id}">Σερβιρίστηκε</button>`)).join('')
            : '<div class="nothing">Τίποτα έτοιμο ακόμη</div>'}
          <h2 class="mt" id="s-kitchen">Στην κουζίνα <span class="n">${inKitchen.length}</span></h2>
          ${inKitchen.length ? inKitchen.map((o) => orderPanel(o)).join('') : '<div class="nothing">Καμία παραγγελία στην κουζίνα</div>'}
        </section>

        <section class="col">
          <h2 id="s-tables">Θέσεις <button class="btn secondary sm push" id="soldOut">Διαθεσιμότητα πιάτων</button></h2>
          <div class="tables">
            ${tables.filter((t) => t.active).map((t) => `<button class="tcard ${t.calls.length ? 'call' : t.orders ? 'busy' : ''}" data-table="${t.id}">
              <span class="tkind">${esc((KIND[t.kind] || KIND.table).one)}</span>
              <b>${esc(t.label)}</b>
              ${t.orders ? `<div class="small">${t.total || !waitingAt.has(t.id) ? euro(t.total) : 'Προς έγκριση'}</div>` : '<div class="small muted">Ελεύθερο</div>'}
              ${t.total && t.paid >= t.total ? '<span class="badge green">Εξοφλήθηκε</span>' : ''}
              ${t.calls.length ? `<span class="tcalls">${t.calls.map((c) => icon(c === 'bill' ? 'receipt' : 'bell', 14)).join('')}</span>` : ''}
            </button>`).join('')}
          </div>
          <p class="muted small">Πατήστε μια θέση για νέα παραγγελία, λογαριασμό ή μεταφορά.</p>
        </section>
      </div>`;

    $$('[data-call]').forEach((b) => b.onclick = () => act(() => api(`/api/staff/calls/${b.dataset.call}/done`, { method: 'POST' })));
    $$('[data-handover]').forEach((b) => b.onclick = () => handover(Number(b.dataset.handover)));
    $$('[data-redeem]').forEach((b) => b.onclick = () => act(() => api(`/api/staff/orders/${b.dataset.redeem}/redeem`, { method: 'POST' }), 'Η επιβράβευση καταγράφηκε'));
    $$('[data-status]').forEach((b) => b.onclick = () => setStatus(b.dataset.id, b.dataset.status));
    $$('[data-table]').forEach((b) => b.onclick = () => openTable(Number(b.dataset.table)));
    $('#soldOut').onclick = openSoldOut;
  }

  function openTable(id) {
    const t = data.tables.find((x) => x.id === id);
    if (!t) return;
    const orders = data.orders.filter((o) => o.tableId === id);
    const billable = orders.filter((o) => o.status !== 'rejected' && o.status !== 'pending');
    const billCall = data.calls.find((c) => c.tableId === id && c.type === 'bill');
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>${esc(spotName(t.kind, t.label))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      <div class="row" style="margin:0 0 .9rem">
        <button class="btn" id="newOrder">${icon('plus', 16)} Νέα παραγγελία</button>
        ${orders.length ? `<button class="btn secondary" id="moveT">Μεταφορά σε άλλη θέση</button>` : ''}
      </div>
      ${orders.length ? orders.map((o) => orderPanel(o, '', { fix: true })).join('') : '<p class="muted">Δεν υπάρχουν ανοιχτές παραγγελίες.</p>'}
      ${billable.length ? `
        <div class="sum-row"><span>Σύνολο</span><span>${euro(t.total)}</span></div>
        ${t.paid ? `<p class="badge green">Εξοφλήθηκε online: ${euro(t.paid)}</p>` : ''}
        <div class="close-box">
          <div class="field"><span class="lbl">Τρόπος πληρωμής</span>
            <div class="seg" id="pay">
              ${[['cash', 'Μετρητά'], ['card', 'Κάρτα'], ['online', 'Online'], ...(t.kind === 'room' ? [['room', 'Δωμάτιο']] : [])].map(([k, l]) => `<button type="button" data-pay="${k}"
                class="${(t.paid >= t.total ? 'online' : billCall?.paymentMethod || 'cash') === k ? 'active' : ''}">${l}</button>`).join('')}
            </div>
          </div>
          <label class="field"><span>Αρ. απόδειξης ταμειακής / ΜΑΡΚ (προαιρετικό)</span>
            <input class="input" id="fiscal" maxlength="80" placeholder="Από την ταμειακή ή τον πάροχο"></label>
          <label class="switch"><input type="checkbox" id="printR" checked> Εκτύπωση απόδειξης λογαριασμού</label>
          <button class="btn block success" id="closeT">Εξόφληση και κλείσιμο</button>
          <p class="muted small">Η απόδειξη αποθηκεύεται και ο πελάτης λαμβάνει ψηφιακό αντίγραφο στο κινητό του.
            Η νόμιμη απόδειξη εκδίδεται από το ταμείο σας.${orders.some((o) => o.status === 'pending') ? ' Όσες παραγγελίες δεν εγκρίθηκαν δεν χρεώνονται και ακυρώνονται.' : ''}</p>
        </div>` : ''}
    `);
    const reopen = () => { close(); openTable(id); };
    $('#newOrder', el).onclick = () => { close(); takeOrder(t); };
    $('#moveT', el)?.addEventListener('click', () => { close(); moveTable(t); });
    $$('[data-fix]', el).forEach((b) => b.onclick = () => fixOrder(Number(b.dataset.fix), reopen));
    $$('[data-redeem]', el).forEach((b) => b.onclick = () => act(() => api(`/api/staff/orders/${b.dataset.redeem}/redeem`, { method: 'POST' }), 'Η επιβράβευση καταγράφηκε').then(reopen));
    $$('[data-pay]', el).forEach((b) => b.onclick = () => $$('[data-pay]', el).forEach((x) => x.classList.toggle('active', x === b)));
    $('#closeT', el)?.addEventListener('click', async () => {
      const paymentMethod = $('[data-pay].active', el)?.dataset.pay || 'cash';
      const fiscalRef = $('#fiscal', el).value.trim();
      // Open the print window now (inside the click) so the browser does not block it.
      const win = $('#printR', el).checked ? window.open('about:blank', '_blank') : null;
      try {
        const { receipt } = await api(`/api/staff/tables/${id}/close`, { method: 'POST', body: { paymentMethod, fiscalRef } });
        close();
        toast(receipt ? `${spotName(t.kind, t.label)}: έκλεισε · Απόδειξη ${receipt.number}` : `${spotName(t.kind, t.label)}: έκλεισε`, 'ok');
        if (win && receipt) win.location = `/staff/print/receipt/${receipt.id}?auto=1`;
        else win?.close();
        await load();
      } catch (e) { win?.close(); toast(errText(e), 'err'); }
    });
  }

  // The waiter takes the order at the table: it goes straight to the kitchen and onto the bill. The menu fills the
  // screen with search and categories on top; a tap on a dish adds it and its portions change right on its row; the
  // order is checked on a second view (portions, notes for the kitchen) and sent from there.
  async function takeOrder(t) {
    let menu;
    try { menu = await api(`/api/staff/tables/${t.id}/menu`); } catch (e) { toast(errText(e), 'err'); return; }
    const cart = []; // { key, id, name, unit, qty, options: [[g, c]], optText, note }
    let cat = 0;
    let q = '';
    let review = false;
    let orderNote = '';
    const notesOpen = new Set();
    const { el, close } = sheet(`
      <div class="op-head">
        <div class="sheet-head"><h2>Νέα παραγγελία · ${esc(spotName(t.kind, t.label))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
        <div class="op-tools" id="tools">
          <label class="op-search">${icon('search', 16)}<input class="input" id="q" type="search" placeholder="Αναζήτηση πιάτου" autocomplete="off"></label>
          <div class="chips pick-cats" id="cats">${[[0, 'Όλα'], ...menu.categories.map((c) => [c.id, itemName(c.name)])]
    .map(([id, n]) => `<button type="button" class="chip ${id === cat ? 'active' : ''}" data-cat="${id}">${esc(n)}</button>`).join('')}</div>
        </div>
      </div>
      <div class="op-body" id="body"></div>
      <div class="op-foot" id="foot"></div>`);
    el.classList.add('wide', 'order-sheet');
    const byId = (id) => menu.items.find((i) => i.id === Number(id));
    const count = () => cart.reduce((s, l) => s + l.qty, 0);
    const total = () => cart.reduce((s, l) => s + l.unit * l.qty, 0);
    const inCart = (id) => cart.filter((l) => l.id === id).reduce((s, l) => s + l.qty, 0);

    // A dish: a tap adds one; once in the order, a dish without choices shows − n + on its row.
    const row = (i) => {
      const n = inCart(i.id);
      const simple = !i.options.length;
      return `<div class="pick${n ? ' in' : ''}" data-add="${i.id}" role="button" tabindex="0">
        ${i.image ? `<img class="pick-img" src="${esc(i.image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
        <div class="grow"><b>${esc(itemName(i.name))}</b><span class="pick-meta"><span class="pick-price">${euro(i.price)}</span>${simple ? '' : '<span>με επιλογές</span>'}${i.lowStock ? `<span class="low">απομένουν ${i.lowStock}</span>` : ''}</span></div>
        ${n && simple ? `<div class="qty"><button type="button" data-less="${i.id}" aria-label="−">${icon('minus', 14)}</button><span>${n}</span><button type="button" data-more="${i.id}" aria-label="+">${icon('plus', 14)}</button></div>`
    : `${n ? `<span class="pick-n">${n}</span>` : ''}<span class="pick-add" aria-hidden="true">${icon('plus', 16)}</span>`}
      </div>`;
    };
    const drawMenu = () => {
      const words = q.trim().toLowerCase();
      const list = menu.items.filter((i) => (!cat || i.categoryId === cat)
        && (!words || Object.values(i.name).some((n) => String(n).toLowerCase().includes(words))));
      // All dishes: in groups by category, like the printed menu.
      const groups = !cat && !words ? menu.categories.map((c) => [c, list.filter((i) => i.categoryId === c.id)]).filter(([, l]) => l.length) : null;
      $('#body', el).innerHTML = !list.length ? '<p class="muted op-empty">Δεν βρέθηκε πιάτο.</p>'
        : groups ? groups.map(([c, l]) => `<h3 class="pick-group">${esc(itemName(c.name))}<span>${l.length}</span></h3>${l.map(row).join('')}`).join('')
          : list.map(row).join('');
    };
    // The order before it is sent: portions, a note for the kitchen on each dish and on the whole order.
    const drawReview = () => {
      $('#body', el).innerHTML = `<button type="button" class="linklike op-back" data-back>${icon('chevronLeft', 15)} Πίσω στο μενού</button>
        <h3 class="pick-group">Η παραγγελία<span>${count()}</span></h3>
        ${cart.map((l, n) => `<div class="cline">
          <div class="grow"><b>${esc(l.name)}</b>${l.optText ? `<span class="iopt">${esc(l.optText)}</span>` : ''}
            ${notesOpen.has(n) ? `<input class="input op-note" data-note-input="${n}" maxlength="200" placeholder="Σημείωση για την κουζίνα" value="${esc(l.note)}">`
    : `${l.note ? `<span class="inote">${esc(l.note)}</span>` : ''}<button type="button" class="linklike small" data-note="${n}">${l.note ? 'Αλλαγή σημείωσης' : 'Σημείωση για την κουζίνα'}</button>`}</div>
          <div class="qty"><button type="button" data-dec="${n}" aria-label="−">${icon('minus', 14)}</button><span>${l.qty}</span><button type="button" data-inc="${n}" aria-label="+">${icon('plus', 14)}</button></div>
          <span class="cprice">${euro(l.unit * l.qty)}</span></div>`).join('')}
        <input class="input op-onote" id="onote" maxlength="300" placeholder="Σημείωση για όλη την παραγγελία" value="${esc(orderNote)}">`;
      $$('[data-note-input]', el).forEach((inp) => { inp.oninput = () => { cart[inp.dataset.noteInput].note = inp.value.trim().slice(0, 200); }; });
      $('[data-note-input]', el)?.focus();
      $('#onote', el).oninput = (e) => { orderNote = e.target.value; };
    };
    const drawFoot = () => {
      $('#foot', el).innerHTML = !cart.length ? '<p class="op-hint">Πατήστε ένα πιάτο για να το προσθέσετε.</p>'
        : review ? `<button class="btn block success" id="send">Αποστολή στην κουζίνα · ${euro(total())}</button>`
          : `<button class="btn block op-next" id="next"><span class="op-count">${count()}</span><span>Έλεγχος και αποστολή</span><b>${euro(total())}</b></button>`;
      $('#send', el)?.addEventListener('click', send);
      $('#next', el)?.addEventListener('click', () => { review = true; redraw(); $('#body', el).scrollTop = 0; });
    };
    const redraw = () => {
      if (!cart.length) review = false;
      $('#tools', el).hidden = review;
      if (review) drawReview(); else drawMenu();
      drawFoot();
    };
    const addLine = (item, options = [], optText = '', extra = 0) => {
      const key = JSON.stringify([item.id, options]);
      const same = cart.find((l) => l.key === key && !l.note);
      if (same) same.qty += 1;
      else cart.push({ key, id: item.id, name: itemName(item.name), unit: item.price + extra, qty: 1, options, optText, note: '' });
      navigator.vibrate?.(10);
      redraw();
    };
    const add = (item) => (item.options.length ? pickOptions(item, addLine) : addLine(item));
    // One portion less of a dish, from its last line.
    const removeOne = (id) => {
      const n = cart.map((l) => l.id).lastIndexOf(id);
      if (n < 0) return;
      cart[n].qty -= 1;
      if (!cart[n].qty) { cart.splice(n, 1); notesOpen.clear(); }
      redraw();
    };
    $('#body', el).addEventListener('click', (e) => {
      const b = e.target.closest('button, [data-add]');
      if (!b) return;
      if (b.dataset.less) removeOne(Number(b.dataset.less));
      else if (b.dataset.more) add(byId(b.dataset.more));
      else if (b.dataset.inc) { cart[b.dataset.inc].qty += 1; redraw(); }
      else if (b.dataset.dec) { const l = cart[b.dataset.dec]; l.qty -= 1; if (!l.qty) { cart.splice(b.dataset.dec, 1); notesOpen.clear(); } redraw(); }
      else if (b.dataset.note) { notesOpen.add(Number(b.dataset.note)); redraw(); }
      else if (b.dataset.back !== undefined) { review = false; notesOpen.clear(); redraw(); }
      else if (b.dataset.add) add(byId(b.dataset.add));
    });
    $('#body', el).addEventListener('keydown', (e) => {
      const r = e.target.closest('[data-add]');
      if (r && e.target === r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); add(byId(r.dataset.add)); }
    });
    const send = async (e) => {
      e.target.disabled = true;
      try {
        await api(`/api/staff/tables/${t.id}/orders`, { method: 'POST', body: {
          items: cart.map((l) => ({ id: l.id, qty: l.qty, options: l.options, note: l.note })), note: orderNote.trim() } });
        close();
        toast(`${spotName(t.kind, t.label)}: η παραγγελία στάλθηκε στην κουζίνα`, 'ok');
        await load();
      } catch (err) { e.target.disabled = false; toast(errText(err), 'err'); }
    };
    $('#q', el).oninput = (e) => { q = e.target.value; drawMenu(); };
    $$('[data-cat]', el).forEach((b) => b.onclick = () => {
      cat = Number(b.dataset.cat);
      $$('[data-cat]', el).forEach((x) => x.classList.toggle('active', x === b));
      drawMenu();
      $('#body', el).scrollTop = 0;
    });
    redraw();
  }

  // Choices of a dish (e.g. cooking, extras): required groups must be answered.
  function pickOptions(item, done) {
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>${esc(itemName(item.name))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      ${item.options.map((g, gi) => `<div class="field"><span class="lbl">${esc(itemName(g.name))}${g.required ? ' <span class="badge amber">Υποχρεωτικό</span>' : ''}${g.multi ? ' · πολλαπλή επιλογή' : ''}</span>
        ${g.choices.map((c, ci) => `<label class="switch"><input type="${g.multi ? 'checkbox' : 'radio'}" name="g${gi}" value="${ci}">
          <span>${esc(itemName(c.name))}${c.price_cents && !item.included ? ` <span class="muted">+${euro(c.price_cents)}</span>` : ''}</span></label>`).join('')}</div>`).join('')}
      <button class="btn block" id="okOpt">Προσθήκη</button>`);
    $('#okOpt', el).onclick = () => {
      const picks = [];
      let extra = 0;
      const names = [];
      for (const [gi, g] of item.options.entries()) {
        const chosen = $$(`[name="g${gi}"]:checked`, el).map((x) => Number(x.value));
        if (g.required && !chosen.length) return toast(`Διαλέξτε: ${itemName(g.name)}`, 'err');
        for (const ci of chosen) {
          picks.push([gi, ci]);
          names.push(itemName(g.choices[ci].name));
          if (!item.included) extra += g.choices[ci].price_cents || 0;
        }
      }
      close();
      done(item, picks, names.join(', '), extra);
    };
  }

  // Correction of an order: fewer portions or a dish removed. Kept on the order with who made it.
  function fixOrder(orderId, back) {
    const o = data.orders.find((x) => x.id === orderId);
    if (!o) return;
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>Διόρθωση · #${o.id} · ${esc(spotName(o.tableKind, o.tableLabel))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      <p class="muted small" style="margin-top:0">Για λάθος καταχώριση, αλλαγή γνώμης ή επιστροφή πιάτου. Κάθε διόρθωση καταγράφεται με το όνομά σας και
        φαίνεται στο ιστορικό παραγγελιών του ιδιοκτήτη.</p>
      <label class="field"><span>Αιτία (προαιρετικό)</span><input class="input" id="why" maxlength="120" placeholder="π.χ. λάθος πιάτο, ο πελάτης το ακύρωσε"></label>
      ${o.items.map((i) => {
        const free = i.qty - i.paidQty;
        return `<div class="cline"><div class="grow"><b>${i.qty}× ${esc(itemName(i.name))}</b>${optionNames(i) ? `<span class="iopt">${esc(optionNames(i))}</span>` : ''}
          ${i.paidQty ? `<span class="muted small">${i.paidQty} πληρώθηκαν από το κινητό</span>` : ''}</div>
          ${free > 0 ? `<button class="btn secondary sm" data-v="${i.id}" data-q="1">−1</button>
            ${free > 1 ? `<button class="btn danger sm" data-v="${i.id}" data-q="${free}">Αφαίρεση όλων</button>` : `<button class="btn danger sm" data-v="${i.id}" data-q="1">Αφαίρεση</button>`}` : ''}</div>`;
      }).join('')}
      ${['pending', 'accepted'].includes(o.status) && o.items.every((i) => !i.paidQty) ? '<button class="btn danger block" id="cancelAll" style="margin-top:1rem">Ακύρωση όλης της παραγγελίας</button>' : ''}`);
    const after = async (ok) => { if (ok) { close(); back(); } };
    $$('[data-v]', el).forEach((b) => b.onclick = async () => after(await act(() => api(`/api/staff/orders/${o.id}/void`, { method: 'POST',
      body: { line: Number(b.dataset.v), qty: Number(b.dataset.q), reason: $('#why', el).value.trim() } }), 'Η παραγγελία διορθώθηκε')));
    $('#cancelAll', el)?.addEventListener('click', async () => {
      if (!confirm('Ακύρωση όλης της παραγγελίας;')) return;
      after(await act(() => api(`/api/staff/orders/${o.id}/status`, { method: 'POST', body: { status: 'rejected' } }), 'Η παραγγελία ακυρώθηκε'));
    });
  }

  // The party moves: open orders, phone payments and calls go to the new spot.
  function moveTable(t) {
    const targets = data.tables.filter((x) => x.active && x.id !== t.id);
    const { el, close } = sheet(`
      <div class="sheet-head"><h2>Μεταφορά από ${esc(spotName(t.kind, t.label))}</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      <p class="muted small" style="margin-top:0">Οι ανοιχτές παραγγελίες και ό,τι έχει πληρωθεί από το κινητό πηγαίνουν στη νέα θέση.
        Αν εκεί υπάρχει ήδη λογαριασμός, ενώνονται.</p>
      <div class="tables">${targets.map((x) => `<button class="tcard ${x.orders ? 'busy' : ''}" data-to="${x.id}">
        <span class="tkind">${esc((KIND[x.kind] || KIND.table).one)}</span><b>${esc(x.label)}</b>
        <div class="small ${x.orders ? '' : 'muted'}">${x.orders ? euro(x.total) : 'Ελεύθερο'}</div></button>`).join('')}</div>`);
    $$('[data-to]', el).forEach((b) => b.onclick = async () => {
      const to = targets.find((x) => x.id === Number(b.dataset.to));
      if (to.orders && !confirm(`Η θέση ${to.label} έχει ήδη λογαριασμό. Ένωση των λογαριασμών;`)) return;
      if (await act(() => api(`/api/staff/tables/${t.id}/move`, { method: 'POST', body: { to: to.id } }), `Μεταφέρθηκε: ${spotName(t.kind, t.label)} → ${spotName(to.kind, to.label)}`)) close();
    });
  }

  async function openSoldOut() {
    const items = await api('/api/staff/items');
    const { el } = sheet(`
      <div class="sheet-head"><h2>Διαθεσιμότητα πιάτων</h2><button class="icon-btn" data-close>${icon('x', 18)}</button></div>
      <p class="muted small">Ό,τι απενεργοποιήσετε εμφανίζεται αμέσως ως «Εξαντλήθηκε» στους πελάτες.</p>
      <input class="input" id="sq" type="search" placeholder="Αναζήτηση πιάτου" style="margin-bottom:.6rem">
      ${items.map((i) => `<label class="switch" data-name="${esc(Object.values(i.name).join(' ').toLowerCase())}"><input type="checkbox" data-item="${i.id}" ${i.available ? 'checked' : ''}>
        <span>${esc(itemName(i.name))}${i.stock != null ? ` <span class="muted small">· ${i.stock} μερίδες</span>` : ''}</span></label>`).join('')}
    `);
    $('#sq', el).oninput = (e) => { const w = e.target.value.trim().toLowerCase(); $$('[data-name]', el).forEach((l) => { l.hidden = !!w && !l.dataset.name.includes(w); }); };
    $$('[data-item]', el).forEach((c) => c.onchange = async () => {
      try {
        await api(`/api/staff/items/${c.dataset.item}/available`, { method: 'POST', body: { available: c.checked } });
        toast(c.checked ? 'Διαθέσιμο ξανά' : 'Σημειώθηκε ως εξαντλημένο', 'ok');
      } catch (e) { toast(errText(e), 'err'); c.checked = !c.checked; }
    });
  }

  // Notifications with the phone locked (Web Push): a button in the bar, and a hint above the screen until they are on.
  async function setupPush() {
    const btn = document.createElement('button');
    btn.id = 'pushBtn';
    btn.title = 'Ειδοποιήσεις στο κινητό';
    document.querySelector('#soundBtn').before(btn);
    const tip = document.createElement('div');
    tip.className = 'push-tip';
    tip.hidden = true;
    $('#app').before(tip);
    const TIPS = {
      off: ['Ειδοποιήσεις και με κλειδωμένο κινητό', 'Κλήσεις και παραγγελίες έρχονται ως ειδοποίηση, ακόμη κι όταν η οθόνη είναι σβηστή.', 'Ενεργοποίηση'],
      install: ['Ειδοποιήσεις στο iPhone', 'Πατήστε Κοινοποίηση και «Προσθήκη στην οθόνη Αφετηρίας». Ανοίξτε το Kalimenu από το εικονίδιο και ενεργοποιήστε τις ειδοποιήσεις.', ''],
      denied: ['Οι ειδοποιήσεις είναι μπλοκαρισμένες', 'Επιτρέψτε τις ειδοποιήσεις για αυτή τη σελίδα από τις ρυθμίσεις του browser.', ''],
    };
    const draw = (state) => {
      btn.hidden = state === 'unsupported' || state === 'install';
      btn.classList.toggle('on', state === 'on');
      btn.innerHTML = `${icon('bell', 16)}<span>${state === 'on' ? 'Ειδοποιήσεις: ναι' : 'Ειδοποιήσεις: όχι'}</span>`;
      const t = TIPS[state];
      let dismissed = false;
      try { dismissed = sessionStorage.getItem('pushTip') === state; } catch { /* private mode */ }
      tip.hidden = !t || dismissed;
      if (!t) return;
      tip.innerHTML = `<span class="push-ic">${icon('bell', 20)}</span><div class="push-text"><b>${t[0]}</b><p>${t[1]}</p></div>
        ${t[2] ? `<button class="btn sm" data-push>${t[2]}</button>` : ''}<button class="icon-btn" data-hide title="Κλείσιμο">${icon('x', 16)}</button>`;
      tip.querySelector('[data-push]')?.addEventListener('click', toggle);
      tip.querySelector('[data-hide]').onclick = () => { tip.hidden = true; try { sessionStorage.setItem('pushTip', state); } catch { /* private mode */ } };
    };
    async function toggle() {
      try {
        const state = await pushState() === 'on' ? (await disablePush(), 'off') : await enablePush();
        draw(state);
        if (state === 'on') toast('Οι ειδοποιήσεις ενεργοποιήθηκαν', 'ok');
      } catch { toast('Οι ειδοποιήσεις δεν ενεργοποιήθηκαν σε αυτή τη συσκευή', 'err'); }
    }
    btn.onclick = toggle;
    draw(await pushState().catch(() => 'unsupported'));
    renewPush().catch(() => {});
  }

  liveStaff(load);
  load();
  setInterval(() => data && render(), 30_000);
}
