/* After a booking is made: take the deposit and/or save the client's card.

   Public — the person paying is not signed in to anything. The booking page
   already showed the client the deposit, the deadline and the fee (see
   booking-policy.js) before they confirmed; this does what they agreed to.

   ROUTING: the appointment's stylist decides whose Stripe account it lands on
   (an independent stylist's own, otherwise the salon's). Direct charges with
   the Stripe-Account header — the money goes salon/stylist <- client and we
   take nothing.

   WHAT HAPPENS
     deposit due      -> Stripe Checkout, payment mode, card SAVED for later
                         (setup_future_usage=off_session) so a no-show fee can
                         be charged to it if the client agreed to one.
     no deposit, but a no-show fee + card wanted (required, or the client
     ticked "save my card")
                      -> Stripe Checkout, setup mode: card saved, $0 charged.
     neither          -> nothing; the page just shows the confirmation.

   The amounts come from Supabase + the salon's settings, never from the
   client — a client can't talk their own price down.

   POST {slug, bookingId, clientEmail?, clientName?, saveCard?}
     -> {ok, depositRequired:true, url, amountCents, mode:'payment'|'setup'}
      | {ok:true, depositRequired:false}                                       */

import { cors, json, parseBody, normSlug, normId, getSalonRegistry } from './_lib.js';
import { stripeConfigured, stripeFetch } from './_stripe.js';
import { sbReady, sbSalon, sbSelect } from './_supabase.js';
import { computePolicy, readDeposit, writeDeposit } from './_noshow.js';

const NO_DEPOSIT = (headers) => json(200, { ok: true, depositRequired: false }, headers);

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);

  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);

  const slug = normSlug(body.slug);
  const bookingId = normId(body.bookingId);
  if (!slug || !bookingId) return json(400, { error: 'Missing booking.' }, c.headers);

  try {
    const registry = await getSalonRegistry(slug);
    if (!registry || !stripeConfigured(slug) || !sbReady()) return NO_DEPOSIT(c.headers);
    const salon = await sbSalon(slug);
    if (!salon) return NO_DEPOSIT(c.headers);

    /* Authoritative appointment: who it's with and which services. */
    const rows = await sbSelect('appointment',
      `id=eq.${bookingId}&salon_id=eq.${salon.id}&limit=1`
      + `&select=id,starts_at,status,stylist_id,client:client_id(email,name),appointment_service(service_id)`);
    const appt = Array.isArray(rows) ? rows[0] : null;
    if (!appt || ['pending', 'confirmed'].indexOf(appt.status) === -1) return NO_DEPOSIT(c.headers);

    const existing = await readDeposit(slug, bookingId);
    if (existing && ['paid', 'card_saved', 'refunded'].indexOf(existing.status) !== -1) {
      return json(200, { ok: true, depositRequired: false, alreadyDone: true }, c.headers);
    }

    const pol = await computePolicy({
      slug, registry, salon,
      serviceIds: (appt.appointment_service || []).map(x => x.service_id),
      stylistId: appt.stylist_id
    });
    const wantsCard = pol.card === 'required' || (pol.card === 'optional' && body.saveCard === true);
    if (!pol.depositCents && !(pol.feeCents && wantsCard)) return NO_DEPOSIT(c.headers);

    const clientEmail = String(body.clientEmail || (appt.client && appt.client.email) || '').trim().slice(0, 254);
    const clientName = String(body.clientName || (appt.client && appt.client.name) || 'a client').trim().slice(0, 120);
    const salonName = registry.name || slug;
    const siteUrl = `https://salonvine.com/s/${slug}`;
    const meta = { slug, bookingId, kind: pol.depositCents ? 'deposit' : 'card', payType: pol.payType };
    const mode = pol.depositCents ? 'payment' : 'setup';

    const params = {
      mode,
      payment_method_types: ['card'],
      customer_creation: mode === 'payment' ? 'always' : undefined,
      customer_email: clientEmail || undefined,
      metadata: meta,
      success_url: `${siteUrl}?deposit=${mode === 'payment' ? 'paid' : 'card'}&b=${encodeURIComponent(bookingId)}&cs={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}?deposit=cancelled&b=${encodeURIComponent(bookingId)}`
    };
    if (mode === 'payment') {
      params.line_items = [{
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: pol.depositCents,
          product_data: {
            name: `Booking deposit — ${salonName}`,
            description: 'Comes off your bill at the appointment. Refunded in full if you cancel in time.'
          }
        }
      }];
      params.payment_intent_data = {
        description: `Deposit for ${clientName} at ${salonName}`,
        metadata: meta,
        /* keep the card so the salon can charge an agreed no-show fee later */
        setup_future_usage: pol.feeCents ? 'off_session' : undefined
      };
    } else {
      params.setup_intent_data = {
        description: `Card on file for ${clientName} at ${salonName} (no-show fee only)`,
        metadata: meta
      };
    }
    if (mode === 'setup') {
      /* Checkout needs a customer to attach the saved card to */
      const cust = await stripeFetch('customers', {
        name: clientName, email: clientEmail || undefined,
        metadata: { slug, bookingId }
      }, { account: pol.account, slug, idempotencyKey: `cust_${slug}_${bookingId}` });
      params.customer = cust.id;
      delete params.customer_email;
      delete params.customer_creation;
    }

    const session = await stripeFetch('checkout/sessions', params, {
      account: pol.account, slug,
      /* one appointment, one session — a double tap or reload can't make two */
      idempotencyKey: `nsp_${slug}_${bookingId}_${mode}`
    });

    await writeDeposit(slug, bookingId, {
      status: mode === 'payment' ? 'pending' : 'card_pending',
      kind: meta.kind,
      sessionId: session.id,
      account: pol.account,
      payType: pol.payType,
      cents: pol.depositCents,
      stylistEmail: pol.stylistEmail,
      clientEmail, clientName,
      customer: params.customer || '',
      policy: {
        depositCents: pol.depositCents, feeCents: pol.feeCents,
        windowHours: pol.windowHours, startsAt: appt.starts_at, services: pol.services
      },
      createdAt: Date.now()
    });

    return json(200, { ok: true, depositRequired: true, url: session.url, amountCents: pol.depositCents, mode }, c.headers);
  } catch (e) {
    console.error('booking-deposit', e && e.message);
    /* The booking is already saved in Supabase — a payment hiccup must never
       cost it. Tell the page to just confirm; the salon sees "deposit not paid". */
    return NO_DEPOSIT(c.headers);
  }
};
