/* Keep the sign-in and signup functions warm.

   Each Netlify function runs in its own small server that goes to sleep
   after a few idle minutes; the first visitor after that waits while it
   starts up again ("cold start"). Every 5 minutes this pokes the
   functions people wait on most — login, find-my-site, promo check,
   signup, password reset, booking times — with a harmless OPTIONS request
   (it touches no data), and runs one tiny database read so the database
   connection stays ready too. Scheduled in netlify.toml. */

import { APP_URL } from './_lib.js';
import { sbReady, sbSelect } from './_supabase.js';

const HOT = [
  'login', 'find-site-proxy', 'promo-check', 'signup-proxy',
  'forgot-password', 'availability', 'me', 'bookings'
];

export default async () => {
  const started = Date.now();
  const results = await Promise.all(HOT.map(async (fn) => {
    const t = Date.now();
    try {
      const res = await fetch(`${APP_URL}/.netlify/functions/${fn}`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://salonvine.com' },
        signal: AbortSignal.timeout(8000)
      });
      return `${fn}:${res.status}:${Date.now() - t}ms`;
    } catch (e) {
      return `${fn}:fail:${Date.now() - t}ms`;
    }
  }));
  let db = 'skipped';
  if (sbReady()) {
    const t = Date.now();
    try { await sbSelect('salon', 'select=slug&limit=1'); db = `${Date.now() - t}ms`; }
    catch (e) { db = 'fail'; }
  }
  console.log(`keep-warm ${Date.now() - started}ms | db ${db} | ${results.join(' ')}`);
  return new Response('ok', { status: 200 });
};
