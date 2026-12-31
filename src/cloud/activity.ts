export type Interval = { start: number; end: number };

// Seconds in UTC. No input details leave this counter.
export function activityClock(send: (interval: Interval) => void) {
  let since: number | null = null;
  let last = 0;
  function flush(now: number, stop = false) {
    if (since === null) return;
    const end = Math.min(now, last + 60);
    // Sleep, blocked event loop or clock adjustment: never fill a long gap.
    if (end > since && end - since <= 75 && now - end < 90) send({ start: since, end });
    since = stop || now >= last + 60 || now < since ? null : now;
  }
  return {
    input(now: number) {
      if (since !== null && (now >= last + 60 || now - since >= 60 || now < last)) flush(now);
      since ??= now;
      last = now;
    },
    tick(now: number) {
      if (since !== null && (now - since >= 60 || now >= last + 60)) flush(now);
    },
    pause(now: number) { flush(now, true); },
  };
}

export const preference = 'webcad.statistics';
const guestKey = 'webcad.statistics.guest';
export function guestId(storage: Storage) {
  const id = storage.getItem(guestKey) || crypto.randomUUID();
  storage.setItem(guestKey, id);
  return id;
}

export function chooseStatistics(enabled: boolean) {
  try {
    localStorage.setItem(preference, enabled ? 'yes' : 'no');
    if (!enabled) localStorage.removeItem(guestKey);
  } catch { /* No storage means no collection. */ }
  window.dispatchEvent(new Event(preference));
}

export function collectActivity(account: string | null, editor: boolean) {
  let identity: { account: string } | { guest: string };
  try { identity = account ? { account } : { guest: guestId(localStorage) }; }
  catch { return; }
  const now = () => Math.floor(Date.now()/1000);
  const visible = () => !document.hidden && document.hasFocus();
  let lastReport = 0;
  function send(interval: Interval) {
    try {
      if (localStorage.getItem(preference) !== 'yes' || !navigator.onLine) return;
      lastReport = interval.end;
      void fetch('https://api.cad.ya-erm.ru/activity', {
        method: 'POST', credentials: account ? 'include' : 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        keepalive: true, signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...identity, ...interval }),
      }).catch(() => {});
    } catch { /* Statistics must not interfere with offline work. */ }
  }
  const clock = activityClock(send);
  const visit = () => {
    const at = now();
    if (visible() && at - lastReport >= 60) send({ start: at, end: at });
  };
  const pause = () => clock.pause(now());
  const visibility = () => visible() ? visit() : pause();
  const input = (event: Event) => {
    if (!event.isTrusted || !visible()) return;
    if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return;
    if (editor) clock.input(now());
    else visit();
  };
  const controller = new AbortController();
  const options = { passive: true, capture: true, signal: controller.signal };
  for (const name of ['pointerdown','pointermove','keydown','wheel','touchmove']) document.addEventListener(name, input, options);
  window.addEventListener('blur', pause, options);
  window.addEventListener('pagehide', pause, options);
  window.addEventListener('focus', visit, options);
  window.addEventListener('pageshow', visit, options);
  document.addEventListener('visibilitychange', visibility, options);
  window.addEventListener('online', visit, options);
  const timer = window.setInterval(() => visible() ? clock.tick(now()) : pause(), 5000);
  visit();
  return () => { controller.abort(); window.clearInterval(timer); pause(); };
}
