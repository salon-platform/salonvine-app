/* Owner actions on one appointment's no-show protection.

   POST {slug, id, action}
     action 'charge'  -> charge the agreed no-show / late-cancel fee to the card
                         the client saved. Only for an appointment marked
                         No-show, or cancelled after the free deadline. The
                         deposit already kept counts toward the fee, so this
                         charges fee − deposit. Never automatic: the portal
                         asks the owner to confirm the amount first.
     action 'waive'   -> let it go; recorded so it shows as Waived.
     action 'refund'  -> give the deposit back (any time).

   Owner only. Everything is recorded at s/<slug>/fees/<id> or on the deposit
   record, and shows in the No-show protection list on the Payments screen. */

import { cors, json, parseBody, normId, requireSalonSession } from './_lib.js';
import { stripeFetch } from './_stripe.js';
import { sbSalon, sbSelect } from './_supabase.js';
import { readDeposit, readFee, writeFee, refundDeposit, money } from './_noshow.js';

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);

  const guard = requireSalonSession(req, body.slug, c.headers);
  if (guard.errorResponse) return guard.errorResponse;
  const { session, slug } = guard;
  if (session.role !== 'admin') return json(403, { error: 'Only the owner can charge or refund.' }, c.headers);

  const id = normId(body.id);
  const action = String(body.action || '');
  if (!id || ['charge', 'waive', 'refund'].indexOf(action) === -1) return json(400, { error: 'Missing details.' }, c.headers);

  try {
    const dep = await readDeposit(slug, id);
    if (!dep) return json(404, { error: 'This appointment has no deposit or saved card.' }, c.headers);

    if (action === 'refund') {
      if (dep.status !== 'paid') return json(400, { error: dep.status === 'refunded' ? 'Already refunded.' : 'There is no paid deposit to refund.' }, c.headers);
      await refundDeposit(slug, id, `refunded by ${session.email}`);
      return json(200, { ok: true, refunded: true }, c.headers);
    }

    const existing = await readFee(slug, id);
    if (existing && existing.status === 'charged') return json(400, { error: 'The fee was already charged.' }, c.headers);

    if (action === 'waive') {
      await writeFee(slug, id, { status: 'waived', cents: 0, at: Date.now(), by: session.email });
      return json(200, { ok: true, waived: true }, c.headers);
    }

    /* ---- charge ---- */
    const feeCents = (dep.policy && dep.policy.feeCents) || 0;
    if (!feeCents) return json(400, { error: 'No no-show fee was part of this booking.' }, c.headers);
    if (!dep.paymentMethod || !dep.customer) return json(400, { error: 'The client didn\'t save a card for this booking, so there is nothing to charge.' }, c.headers);

    const salon = await sbSalon(slug);
    const appt = salon ? (await sbSelect('appointment', `id=eq.${id}&salon_id=eq.${salon.id}&select=status,starts_at,client:client_id(name)&limit=1`))[0] : null;
    if (!appt) return json(404, { error: 'Appointment not found.' }, c.headers);
    const eligible = appt.status === 'no_show' || (['cancelled', 'declined'].indexOf(appt.status) !== -1 && dep.lateCancel);
    if (!eligible) {
      return json(400, { error: 'Only a no-show or a late cancellation can be charged. Mark it as No-show first.' }, c.headers);
    }

    const kept = dep.status === 'paid' ? (dep.cents || 0) : 0;
    const cents = feeCents - kept;
    if (cents < 50) {
      await writeFee(slug, id, { status: 'covered', cents: 0, at: Date.now(), by: session.email, note: 'covered by the deposit' });
      return json(200, { ok: true, covered: true, message: `The ${money(kept)} deposit already covers the fee — nothing more to charge.` }, c.headers);
    }

    const who = (appt.client && appt.client.name) || dep.clientName || 'client';
    try {
      const pi = await stripeFetch('payment_intents', {
        amount: cents, currency: 'usd',
        customer: dep.customer, payment_method: dep.paymentMethod,
        off_session: true, confirm: true,
        description: `${appt.status === 'no_show' ? 'No-show' : 'Late-cancel'} fee — ${who}`,
        metadata: { slug, bookingId: id, kind: 'noshow_fee', by: session.email }
      }, { account: dep.account, slug, idempotencyKey: `nsfee_${slug}_${id}_${((existing && existing.attempts) || 0) + 1}` });
      if (pi.status !== 'succeeded') throw Object.assign(new Error('The card did not go through.'), { stripeError: { code: pi.status } });
      await writeFee(slug, id, { status: 'charged', cents, paymentIntent: pi.id, at: Date.now(), by: session.email, depositKept: kept });
      return json(200, { ok: true, charged: true, cents, message: `Charged ${money(cents)} to the card ending ${dep.cardLast4 || '••••'}.` }, c.headers);
    } catch (e) {
      const code = (e.stripeError && (e.stripeError.decline_code || e.stripeError.code)) || '';
      const why = code === 'authentication_required'
        ? 'The bank wants the client to approve this charge themselves, so it can\'t go through from here. Ask them to pay it in person.'
        : `The card was declined${e.message ? ' (' + e.message + ')' : ''}.`;
      await writeFee(slug, id, { status: 'failed', cents, at: Date.now(), by: session.email, error: why, attempts: ((existing && existing.attempts) || 0) + 1 });
      return json(402, { error: why }, c.headers);
    }
  } catch (e) {
    return json(500, { error: 'Something went wrong. Try again.' }, c.headers);
  }
};
