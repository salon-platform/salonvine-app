/* Card readers (Stripe Terminal smart readers — WisePOS E / S700).

   The reader lives on the salon's OWN connected Stripe account, like every
   other payment. No app to install: the portal tells Stripe "charge this on
   that reader" (server-driven), the client taps/inserts their card on the
   reader, and the portal polls pos-confirm until it's paid.

   GET  ?slug=                         -> {ok, ready, readers:[{id,label,status,device}]}
   POST {slug, action:'add', code, label, line1, city, state, postal}   owner only
   POST {slug, action:'remove', readerId}                                owner only
   POST {slug, action:'cancel', readerId}   any staff — stops a payment waiting on the reader

   A Bluetooth reader or "Tap to Pay on iPhone" needs a phone app; this is
   the internet-connected countertop reader, which works from any browser. */

import { cors, json, parseBody, requireSalonSession, getDataStore, userKey } from './_lib.js';
import { stripeConfigured, stripeFetch, payeeFor, readPayments, writePayments, readStaffPayments, writeStaffPayments } from './_stripe.js';

const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 120);

async function payeeOf(slug, session) {
  const user = session.role === 'admin'
    ? { role: 'admin', email: session.email }
    : ((await getDataStore().get(userKey(slug, session.email), { type: 'json' })) || { role: 'stylist', email: session.email });
  return { user, payee: await payeeFor(slug, user) };
}

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  const isGet = req.method === 'GET';
  const body = isGet ? {} : await parseBody(req);
  if (!isGet && !body) return json(400, { error: 'Invalid JSON' }, c.headers);
  const auth = requireSalonSession(req, isGet ? new URL(req.url).searchParams.get('slug') : body.slug, c.headers);
  if (auth.errorResponse) return auth.errorResponse;
  const { session, slug } = auth;
  if (!stripeConfigured(slug)) return json(503, { error: 'Payments are not switched on yet.' }, c.headers);

  try {
    const { payee } = await payeeOf(slug, session);
    const ready = Boolean(payee.accountId && payee.chargesEnabled);
    const opt = { account: payee.accountId, slug };

    if (isGet) {
      if (!ready) return json(200, { ok: true, ready: false, readers: [] }, c.headers);
      const list = await stripeFetch('terminal/readers?limit=20', undefined, opt).catch(() => ({ data: [] }));
      return json(200, {
        ok: true, ready: true,
        readers: (list.data || []).map(r => ({ id: r.id, label: r.label || r.device_type, status: r.status, device: r.device_type }))
      }, c.headers);
    }

    const action = s(body.action, 20);
    if (!ready) return json(400, { error: 'Finish your Stripe setup on the Payments screen first.' }, c.headers);

    if (action === 'cancel') {
      const id = s(body.readerId, 60);
      if (!/^tmr_[A-Za-z0-9]+$/.test(id)) return json(400, { error: 'Missing reader.' }, c.headers);
      await stripeFetch(`terminal/readers/${id}/cancel_action`, {}, opt).catch(() => null);
      return json(200, { ok: true }, c.headers);
    }

    if (session.role !== 'admin' && !payee.own) return json(403, { error: 'Only the owner can add or remove card readers.' }, c.headers);

    if (action === 'add') {
      const code = s(body.code, 60).replace(/\s+/g, '-').toLowerCase();
      if (!code) return json(400, { error: 'Type the code shown on the reader’s screen.' }, c.headers);
      /* one Stripe "location" per account holds its readers */
      const store = payee.own ? await readStaffPayments(slug, session.email) : await readPayments(slug);
      let locationId = store && store.terminalLocationId;
      if (!locationId) {
        const line1 = s(body.line1), city = s(body.city, 60), state = s(body.state, 2).toUpperCase(), postal = s(body.postal, 10);
        if (!line1 || !city || !/^[A-Z]{2}$/.test(state) || !/^\d{5}(-\d{4})?$/.test(postal)) {
          return json(400, { error: 'Add the salon’s street address, city, state (2 letters) and ZIP — Stripe needs it once for the reader.', needAddress: true }, c.headers);
        }
        const loc = await stripeFetch('terminal/locations', {
          display_name: s(body.locationName || 'Salon', 60) || 'Salon',
          address: { line1, city, state, postal_code: postal, country: 'US' }
        }, opt);
        locationId = loc.id;
        if (payee.own) await writeStaffPayments(slug, session.email, { ...(store || {}), terminalLocationId: locationId });
        else await writePayments(slug, { ...(store || {}), terminalLocationId: locationId });
      }
      try {
        const r = await stripeFetch('terminal/readers', { registration_code: code, label: s(body.label, 60) || 'Front desk', location: locationId }, opt);
        return json(200, { ok: true, reader: { id: r.id, label: r.label, status: r.status, device: r.device_type } }, c.headers);
      } catch (e) {
        return json(400, { error: 'Stripe didn’t accept that code: ' + e.message + ' Check the code on the reader and try again.' }, c.headers);
      }
    }

    if (action === 'remove') {
      const id = s(body.readerId, 60);
      if (!/^tmr_[A-Za-z0-9]+$/.test(id)) return json(400, { error: 'Missing reader.' }, c.headers);
      await stripeFetch(`terminal/readers/${id}`, undefined, opt);   /* make sure it's this account's */
      try { await stripeFetch(`terminal/readers/${id}`, undefined, { ...opt, method: 'DELETE' }); }
      catch (e) { return json(502, { error: 'Stripe didn’t remove the reader. Try again.' }, c.headers); }
      return json(200, { ok: true }, c.headers);
    }

    return json(400, { error: 'Unknown action.' }, c.headers);
  } catch (e) {
    return json(502, { error: 'Card reader hit a snag: ' + String((e && e.message) || e).slice(0, 160) }, c.headers);
  }
};
