/* No-show protection, per salon: every deposit, saved card and no-show fee.

   GET ?slug=  -> {ok, items:[{id, date, client, service, stylist, status,
                    deposit:{status, cents, cardBrand, cardLast4, refunded},
                    fee:{status, cents, error}, policy, lateCancel, noShow}]}

   Owner only (an independent stylist's money shows in their own Sales list).
   Feeds two places in the portal: the "No-show protection" list on Payments,
   and the deposit/card line + buttons inside each appointment.

   Catch-up: a client who paid and closed the tab before coming back to the
   booking page leaves the deposit "pending" here; up to a few of those are
   re-checked with Stripe on each load, so the list settles itself. */

import { cors, json, requireSalonSession, getDataStore } from './_lib.js';
import { sbSalon, sbSelect, whenText } from './_supabase.js';
import { settle } from './deposit-confirm.js';

async function listWithKeys(store, prefix) {
  const { blobs } = await store.list({ prefix });
  const out = await Promise.all(blobs.slice(0, 500).map(async b => {
    const v = await store.get(b.key, { type: 'json' }).catch(() => null);
    return v ? { id: b.key.slice(prefix.length), v } : null;
  }));
  return out.filter(Boolean);
}

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'GET') return json(405, { error: 'Method not allowed' }, c.headers);
  const url = new URL(req.url);
  const guard = requireSalonSession(req, url.searchParams.get('slug'), c.headers);
  if (guard.errorResponse) return guard.errorResponse;
  const { session, slug } = guard;
  if (session.role !== 'admin') return json(403, { error: 'Owner only.' }, c.headers);

  try {
    const store = getDataStore();
    let [deps, fees] = await Promise.all([
      listWithKeys(store, `s/${slug}/deposits/`),
      listWithKeys(store, `s/${slug}/fees/`)
    ]);

    /* settle a few stragglers (paid at Stripe, never confirmed back) */
    const stale = deps.filter(d => (d.v.status === 'pending' || d.v.status === 'card_pending') && d.v.sessionId
      && Date.now() - (d.v.createdAt || 0) > 60 * 1000).slice(0, 4);
    if (stale.length) {
      await Promise.all(stale.map(d => settle(slug, d.id, d.v.sessionId).catch(() => null)));
      deps = await listWithKeys(store, `s/${slug}/deposits/`);
    }

    const feeBy = {}; fees.forEach(f => { feeBy[f.id] = f.v; });
    const salon = await sbSalon(slug);
    const ids = deps.map(d => d.id).filter(x => /^[0-9a-f-]{36}$/i.test(x));
    const appts = {};
    for (let i = 0; salon && i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await sbSelect('appointment', `id=in.(${chunk.join(',')})&salon_id=eq.${salon.id}`
        + '&select=id,status,starts_at,client:client_id(name),stylist:stylist_id(name),appointment_service(sequence,service:service_id(name))').catch(() => []);
      rows.forEach(r => { appts[r.id] = r; });
    }

    const items = deps.map(d => {
      const a = appts[d.id] || {};
      const f = feeBy[d.id] || null;
      return {
        id: d.id,
        startsAt: a.starts_at || (d.v.policy && d.v.policy.startsAt) || null,
        date: a.starts_at && salon ? whenText(a.starts_at, salon.timezone) : '',
        client: (a.client && a.client.name) || d.v.clientName || 'Client',
        service: (a.appointment_service || []).sort((x, y) => (x.sequence || 0) - (y.sequence || 0))
          .map(x => x.service && x.service.name).filter(Boolean).join(' + ') || ((d.v.policy && d.v.policy.services) || []).join(' + '),
        stylist: (a.stylist && a.stylist.name) || '',
        apptStatus: a.status || '',
        deposit: {
          status: d.v.status, cents: d.v.cents || 0,
          cardBrand: d.v.cardBrand || '', cardLast4: d.v.cardLast4 || '',
          hasCard: !!(d.v.paymentMethod && d.v.customer),
          refundedAt: d.v.refundedAt || null
        },
        policy: d.v.policy || null,
        lateCancel: !!d.v.lateCancel, noShow: !!d.v.noShow || a.status === 'no_show',
        cancelledBy: d.v.cancelledBy || '',
        fee: f ? { status: f.status, cents: f.cents || 0, error: f.error || '', at: f.at || null } : null
      };
    }).sort((x, y) => (Date.parse(y.startsAt) || 0) - (Date.parse(x.startsAt) || 0));

    return json(200, { ok: true, items }, c.headers);
  } catch (e) {
    return json(500, { error: 'Could not load no-show protection.' }, c.headers);
  }
};
