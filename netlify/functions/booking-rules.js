/* Booking settings an owner controls from the portal (Booking settings card).

   GET  ?slug=           -> public: {ok, rules:{noticeHours}}  (the booking page reads this)
   GET  ?slug=&full=1    -> owner: every setting
   POST {slug, noticeHours, confirmNote, ownerAlerts} -> owner only, saves

   Stored in Netlify Blobs at s/<slug>/booking-rules:
     noticeHours  0-72   how far ahead online bookings must be (0 = any open time)
     confirmNote  text   added to every confirmation & reminder email
     ownerAlerts  bool   email the owner about every new online booking (default on)
   Reminder timing is the day before, set by the database; shown, not edited. */

import { cors, json, parseBody, normSlug, requireSalonSession, getDataStore } from './_lib.js';
import { readRules, rulesKey } from './_rules.js';

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  const url = new URL(req.url);
  try {
    if (req.method === 'GET') {
      const slug = normSlug(url.searchParams.get('slug'));
      if (!slug) return json(400, { error: 'Missing salon.' }, c.headers);
      const rules = await readRules(slug);
      if (url.searchParams.get('full')) {
        const auth = requireSalonSession(req, slug, c.headers);
        if (auth.errorResponse) return auth.errorResponse;
        return json(200, { ok: true, rules }, c.headers);
      }
      return json(200, { ok: true, rules: { noticeHours: rules.noticeHours } }, { ...c.headers, 'Cache-Control': 'public, max-age=60' });
    }
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
    const body = await parseBody(req);
    if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);
    const auth = requireSalonSession(req, body.slug, c.headers);
    if (auth.errorResponse) return auth.errorResponse;
    if (auth.session.role !== 'admin') return json(403, { error: 'Only the salon owner can change booking settings.' }, c.headers);
    const cur = await readRules(auth.slug);
    if (body.noticeHours !== undefined) {
      const n = Math.round(Number(body.noticeHours));
      if (!Number.isFinite(n) || n < 0 || n > 72) return json(400, { error: 'Minimum notice has to be between 0 and 72 hours.' }, c.headers);
      cur.noticeHours = n;
    }
    if (body.confirmNote !== undefined) cur.confirmNote = String(body.confirmNote || '').replace(/\r/g, '').trim().slice(0, 500);
    if (body.ownerAlerts !== undefined) cur.ownerAlerts = !!body.ownerAlerts;
    cur.updatedAt = Date.now();
    await getDataStore().setJSON(rulesKey(auth.slug), cur);
    return json(200, { ok: true, rules: cur }, c.headers);
  } catch (e) {
    return json(500, { error: 'Could not load the booking settings right now.' }, c.headers);
  }
};
