// Notifications on the staff's phones when the screen is locked or the app is closed (Web Push, see server/push.js).
// The waiter screen gets the waiter's notifications; the admin app chooses its topics (reservations, orders, calls, reviews).
import { api } from './util.js';

const SCOPE = '/staff/';
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const bytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function current() {
  const reg = await navigator.serviceWorker.getRegistration(SCOPE);
  return { reg, sub: await reg?.pushManager.getSubscription() };
}

/**
 * 'on', 'off', 'denied' (blocked in the browser), 'install' (iPhone: works only from the icon on the home screen)
 * or 'unsupported'.
 */
export async function pushState() {
  if (!supported()) return iPhone() && !standalone() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission !== 'granted') return 'off';
  return (await current()).sub ? 'on' : 'off';
}

export const PUSH_TOPICS = ['reservations', 'orders', 'calls', 'reviews'];

/** Asks for permission (must run from a tap) and subscribes this phone. Returns the new state.
 *  `topics` (admin app only): what the notifications are about; without it the phone gets the waiter's notifications. */
export async function enablePush({ topics } = {}) {
  // First, while the tap still counts: browsers show the question only in answer to a tap.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await navigator.serviceWorker.register(`${SCOPE}sw.js`, { scope: SCOPE });
  await navigator.serviceWorker.ready;
  const { publicKey } = await api('/api/staff/push');
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another key of the service is replaced.
  if (sub && sub.options?.applicationServerKey && b64(sub.options.applicationServerKey) !== publicKey) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
  try {
    const { sent } = await api('/api/staff/push', { method: 'POST', body: { ...sub.toJSON(), ...(topics ? { topics } : {}) } });
    // The first notification did not get through the browser's push service.
    if (sent != null && !(sent >= 200 && sent < 300)) throw new Error(`push service ${sent}`);
  } catch (e) {
    // Not kept by the service: the phone does not keep it either, so the screen never shows "on" by mistake.
    await sub.unsubscribe().catch(() => {});
    throw e;
  }
  return 'on';
}

/** Renews the subscription of this phone for the person signed in now (each time a staff screen opens); keeps its topics. */
export async function renewPush() {
  if (await pushState() !== 'on') return;
  const { sub } = await current();
  await api('/api/staff/push', { method: 'POST', body: sub.toJSON() }).catch(() => {});
}

/** The topics this phone gets in the admin app (null: none chosen there yet, or not subscribed). */
export async function pushTopics() {
  if (!supported()) return null;
  const { sub } = await current();
  if (!sub) return null;
  const { topics } = await api(`/api/staff/push?endpoint=${encodeURIComponent(sub.endpoint)}`).catch(() => ({ topics: null }));
  return topics;
}

/** Changes the topics of this phone (it must already be subscribed). */
export async function setPushTopics(topics) {
  const { sub } = await current();
  if (!sub) return enablePush({ topics });
  await api('/api/staff/push', { method: 'POST', body: { ...sub.toJSON(), topics } });
  return 'on';
}

/** Stops the notifications on this phone (also on sign-out, so the next person does not get them). */
export async function disablePush() {
  if (!supported()) return;
  const { sub } = await current();
  if (!sub) return;
  await api('/api/staff/push/off', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/**
 * The same for another app of the service with its own worker, scope and API (the super admin's /super):
 * { state, enable, renew, disable }, with the states of pushState().
 */
export function appPush({ scope, script, endpoint }) {
  const mine = async () => {
    const reg = await navigator.serviceWorker.getRegistration(scope);
    return { reg, sub: await reg?.pushManager.getSubscription() };
  };
  async function state() {
    if (!supported()) return iPhone() && !standalone() ? 'install' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission !== 'granted') return 'off';
    const { sub } = await mine();
    if (!sub) return 'off';
    // The service may have dropped it (a new password, or not opened for a month).
    const { on } = await api(`${endpoint}?endpoint=${encodeURIComponent(sub.endpoint)}`).catch(() => ({ on: true }));
    return on ? 'on' : 'off';
  }
  async function enable() {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
    const reg = await navigator.serviceWorker.register(script, { scope });
    await navigator.serviceWorker.ready;
    const { publicKey } = await api(endpoint);
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey && b64(sub.options.applicationServerKey) !== publicKey) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
    try {
      const { sent } = await api(endpoint, { method: 'POST', body: sub.toJSON() });
      if (sent != null && !(sent >= 200 && sent < 300)) throw new Error(`push service ${sent}`);
    } catch (e) {
      await sub.unsubscribe().catch(() => {});
      throw e;
    }
    return 'on';
  }
  /** Keeps this phone subscribed while the app is used (each time it opens). */
  async function renew() {
    if (!supported() || Notification.permission !== 'granted') return;
    const { sub } = await mine();
    if (sub) await api(endpoint, { method: 'POST', body: { ...sub.toJSON(), renew: true } }).catch(() => {});
  }
  async function disable() {
    if (!supported()) return;
    const { sub } = await mine();
    if (!sub) return;
    await api(`${endpoint}/off`, { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return { state, enable, renew, disable };
}

export { iPhone, standalone };
