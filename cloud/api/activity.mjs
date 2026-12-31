import { APP_ORIGIN, SESSION_COOKIE, cookie, header } from './auth.mjs';
import { hashSecret } from './yandex.mjs';
import { createCloudStore } from './cloud-store.mjs';

const day = 86400;
const date = (/** @type {number} */ s) => new Date(s * 1000).toISOString().slice(0, 10);

/** @typedef {{visits:number, seconds:number, last:number}} Daily */
/** @typedef {{last:number, days:Record<string,Daily>, recent:[number,number][]}} Stats */

/** Merge overlapping windows from tabs/devices. Keep only the short overlap window and daily totals.
 * @param {Stats|null} previous @param {number} start @param {number} end @param {number} now */
export function record(previous, start, end, now) {
  const state = previous ?? { last: 0, days: {}, recent: [] };
  const cutoff = date(now - 29 * day);
  for (const key of Object.keys(state.days)) if (key < cutoff) delete state.days[key];
  const daily = (/** @type {number} */ second) => state.days[date(second)] ??= { visits: 0, seconds: 0, last: 0 };
  if (!state.last || start - state.last >= 1800) daily(start).visits++;
  daily(end).last = Math.max(daily(end).last, end);
  state.last = Math.max(state.last, end);
  const covered = new Set();
  for (const [a,b] of state.recent) for (let t = Math.max(a, now - 180); t < b; t++) covered.add(t);
  for (let t = start; t < end; t++) {
    if (covered.has(t)) continue;
    const row = daily(t);
    row.seconds++;
    row.last = Math.max(row.last, t);
    covered.add(t);
  }
  state.recent = [];
  for (const t of [...covered].sort((a,b)=>a-b)) {
    const tail = state.recent.at(-1);
    if (tail && tail[1] === t) tail[1]++;
    else state.recent.push([t,t+1]);
  }
  return state;
}

/** @param {typeof createCloudStore} [store] */
export function createActivityHandler(store = createCloudStore) {
  /** @param {import('./auth.mjs').AuthEvent & {body?:string,isBase64Encoded?:boolean}} event @param {{token?:{access_token?:string}}} context */
  return async (event,context) => {
    const headers = {'Cache-Control':'no-store','Access-Control-Allow-Origin':APP_ORIGIN,
      'Access-Control-Allow-Credentials':'true','Access-Control-Allow-Methods':'POST',
      'Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600'};
    const reply = (/** @type {number} */ statusCode) => ({statusCode, headers, body:'', isBase64Encoded:false});
    if (header(event,'origin') !== APP_ORIGIN || header(event,'authorization')) return reply(403);
    if (event.httpMethod === 'OPTIONS') return reply(204);
    if (event.httpMethod !== 'POST' || header(event,'content-type').split(';')[0] !== 'application/json') return reply(400);
    if (!event.body || event.body.length > 512) return reply(400);
    let input;
    try { input = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body,'base64').toString() : event.body); }
    catch { return reply(400); }
    const now = Math.floor(Date.now()/1000);
    if (!input || Object.keys(input).some(k=>!['guest','account','start','end'].includes(k))) return reply(400);
    const {guest,account,start,end} = input;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < now-180 || end > now+15 ||
        end < start || end-start > 75) return reply(400);
    const secret = cookie(event,SESSION_COOKIE);
    if (guest !== undefined) {
      if (secret || account !== undefined || typeof guest !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(guest)) return reply(400);
    } else if (!secret || typeof account !== 'string') return reply(401);
    if (!context.token?.access_token) return reply(503);
    const signal = AbortSignal.timeout(10000);
    try {
      const db = await store(process.env.YDB_CONNECTION_STRING ?? '',context.token.access_token,signal);
      try {
        if (secret && await db.authenticate(hashSecret(secret)) !== account) return reply(409);
        const actor = secret ? 'u:'+account : 'g:'+hashSecret(guest);
        await db.activity(actor, prev => record(prev,start,end,now),new Date((now+30*day)*1000));
        return reply(204);
      } finally { await db.close(); }
    } catch { return reply(503); }
  };
}
export const activityHandler = createActivityHandler();
