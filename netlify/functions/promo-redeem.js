/* Owner enters a free-forever promo code from Account > Subscription.
   POST {slug, code} -> {ok, billing:{status:'comped', promo, promoLabel}}
   Owner (admin) only. Refuses when a paid subscription already exists. */

import { cors, json, parseBody, requireSalonSession } from './_lib.js';
import { lookupCompPromo, markComped } from './_promo.js';

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);
  const auth = requireSalonSession(req, body.slug, c.headers);
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.session.role !== 'admin') return json(403, { error: 'Only the salon owner can add a promo code.' }, c.headers);
  try {
    const promo = await lookupCompPromo(body.code);
    if (!promo) return json(400, { error: 'That code isn’t valid.' }, c.headers);
    const r = await markComped(auth.slug, promo, auth.session.email);
    if (!r.ok) return json(409, { error: 'This salon already has a paid subscription. Contact SalonVine to switch it to the promo.' }, c.headers);
    return json(200, { ok: true, billing: { status: 'comped', promo: r.billing.promo, promoLabel: r.billing.promoLabel } }, c.headers);
  } catch (e) {
    return json(502, { error: 'Could not check that code right now. Try again in a minute.' }, c.headers);
  }
};
