/* Confirm a deposit got paid (or a card got saved), by asking Stripe — never
   by trusting the browser that just came back from Checkout.

   GET ?slug=&bookingId=&session_id=  -> {ok, paid:boolean, cardSaved:boolean}

   Public: the client landing back on the booking page calls this. It reads the
   record booking-deposit wrote (which knows WHICH account the session was made
   on), checks the session with Stripe on that account, and only marks it paid /
   card saved when Stripe says so AND the session belongs to this exact booking.
   It also keeps the saved card's customer + payment method (never the number —
   Stripe holds that) so the owner can later charge an agreed no-show fee. */

import { cors, json, normSlug, normId, relayMail, getSalonRegistry } from './_lib.js';
import { stripeConfigured, stripeFetch } from './_stripe.js';
import { readDeposit, writeDeposit, money } from './_noshow.js';

/* Check one Checkout session with Stripe and record the result. Also used by
   noshow-list.js to catch up a payment whose client closed the tab before
   coming back to the page. */
export async function settle(slug, bookingId, sessionId) {
  const dep = await readDeposit(slug, bookingId);
  if (!dep || !dep.account) return { status: 404, error: 'Nothing to confirm for this booking.' };
  if (dep.status === 'paid' || dep.status === 'card_saved') {
    return { ok: true, paid: dep.status === 'paid', cardSaved: !!dep.paymentMethod, amountCents: dep.cents || 0 };
  }
  if (dep.sessionId && dep.sessionId !== sessionId) {
    return { status: 403, error: 'That payment does not belong to this booking.' };
  }

  const opts = { account: dep.account, slug };
  const session = await stripeFetch(`checkout/sessions/${encodeURIComponent(sessionId)}`, undefined, opts);
  const meta = session.metadata || {};
  if (meta.slug !== slug || meta.bookingId !== bookingId) {
    return { status: 403, error: 'That payment does not belong to this booking.' };
  }

  let next = null, paymentMethod = '', customer = session.customer || dep.customer || '', paymentIntent = '';
  if (session.mode === 'payment') {
    if (session.payment_status !== 'paid') return { ok: true, paid: false, cardSaved: false };
    paymentIntent = session.payment_intent || '';
    if (paymentIntent) {
      const pi = await stripeFetch(`payment_intents/${encodeURIComponent(paymentIntent)}`, undefined, opts).catch(() => null);
      if (pi) { paymentMethod = pi.payment_method || ''; customer = customer || pi.customer || ''; }
    }
    next = 'paid';
  } else if (session.mode === 'setup') {
    if (session.status !== 'complete' || !session.setup_intent) return { ok: true, paid: false, cardSaved: false };
    const si = await stripeFetch(`setup_intents/${encodeURIComponent(session.setup_intent)}`, undefined, opts);
    if (si.status !== 'succeeded') return { ok: true, paid: false, cardSaved: false };
    paymentMethod = si.payment_method || '';
    customer = customer || si.customer || '';
    next = 'card_saved';
  }
  if (!next) return { ok: true, paid: false, cardSaved: false };

  /* brand + last 4 so the owner knows which card it is — never the number */
  let cardBrand = '', cardLast4 = '';
  if (paymentMethod) {
    const pm = await stripeFetch(`payment_methods/${encodeURIComponent(paymentMethod)}`, undefined, opts).catch(() => null);
    if (pm && pm.card) { cardBrand = pm.card.brand || ''; cardLast4 = pm.card.last4 || ''; }
  }

  const paidCents = next === 'paid' ? (Number(session.amount_total) || dep.cents || 0) : 0;
  await writeDeposit(slug, bookingId, {
    ...dep,
    status: next,
    paidAt: next === 'paid' ? Date.now() : dep.paidAt,
    cardSavedAt: paymentMethod ? Date.now() : dep.cardSavedAt,
    cents: next === 'paid' ? paidCents : (dep.cents || 0),
    paymentIntent, customer, paymentMethod, cardBrand, cardLast4
  });

  /* Tell whoever the money went to. A mail hiccup never un-pays it. */
  if (next === 'paid') {
    try {
      const registry = await getSalonRegistry(slug);
      const who = dep.clientName || 'A client';
      const to = [];
      if (registry && registry.email) to.push(registry.email);
      if (dep.payType === 'independent' && dep.stylistEmail && to.indexOf(dep.stylistEmail) === -1) to.push(dep.stylistEmail);
      for (const addr of to) {
        await relayMail({
          to: addr,
          subject: `Deposit paid — ${who} (${money(paidCents)})`,
          text: `${who} just paid a ${money(paidCents)} deposit to hold their appointment.\n\n`
            + `Email: ${dep.clientEmail || '—'}\n\n`
            + `The money is in ${dep.payType === 'independent' ? 'the stylist\'s own' : 'your'} Stripe account — Salon Vine never touches it.\n`
            + `See it in the portal: https://app.salonvine.com/p/${slug}`
        });
      }
    } catch (e) { /* never fail a paid deposit on a mail hiccup */ }
  }

  return { ok: true, paid: next === 'paid', cardSaved: !!paymentMethod, amountCents: paidCents };
}

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'GET') return json(405, { error: 'Method not allowed' }, c.headers);

  const url = new URL(req.url);
  const slug = normSlug(url.searchParams.get('slug'));
  const bookingId = normId(url.searchParams.get('bookingId'));
  const sessionId = String(url.searchParams.get('session_id') || '').trim().slice(0, 200);
  if (!slug || !bookingId || !sessionId) return json(400, { error: 'Missing details.' }, c.headers);
  if (!stripeConfigured(slug)) return json(503, { error: 'Payments are not switched on.' }, c.headers);

  try {
    const r = await settle(slug, bookingId, sessionId);
    if (r.status) return json(r.status, { error: r.error }, c.headers);
    return json(200, r, c.headers);
  } catch (e) {
    return json(502, { error: 'Could not confirm the payment yet.' }, c.headers);
  }
};
