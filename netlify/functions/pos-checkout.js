/* In-person checkout — the register button for the portal.

   A stylist finishes an appointment, taps Checkout, enters the amount, hands
   the phone over for the tip screen, and takes the card — typed in on this
   phone, or paid on the CUSTOMER'S phone (Apple Pay / Google Pay) via QR.

   GET  ?slug=<slug>       -> {ok, ready, connected, chargesEnabled, payType,
                                  own}
                              Any signed-in staff member. Lets the Checkout
                              screen say "ask the owner to finish Stripe
                              setup" — or, for a booth renter, "set up your
                              own Stripe" — instead of failing at the last
                              step.
   POST {slug, amountCents, tipCents, bookingId?, service?, client?, saleId,
         items?:[{id,qty}]}
                           amountCents is the SERVICE amount. Retail comes
                           through as items and is priced HERE from the
                           salon's own product table — a browser never gets
                           to name its own price.
                           -> {ok, url, sessionId, baseCents, tipCents,
                               feeCents, totalCents}

   Any signed-in staff member can ring up a sale (a register the stylists
   can't use is not a register); only the owner can change payment SETTINGS,
   which stay behind payments.js.

   Card processing fee: OFF unless the owner turns on "Client pays the card
   fee" (Payments). When on, Stripe's fee is added as its own line item,
   capped at 3% of the sale (the card networks' surcharge limit). Computed
   HERE, never trusted from the browser.

   Direct charge on a connected account (Stripe-Account header), no
   application fee — Salon Vine takes nothing, same as deposits.

   WHOSE account depends on the stylist ringing it up. Commission stylists
   charge to the salon's; a stylist the owner has marked independent (booth
   rent) charges to her own. The account is resolved HERE from the signed-in
   session, never from anything the browser sends. */

import {
  cors, json, parseBody, normId, requireSalonSession, getDataStore, userKey
} from './_lib.js';
import {
  stripeConfigured, stripeFetch, payeeFor, canSellProducts,
  readPayments, writePayments, readStaffPayments, writeStaffPayments
} from './_stripe.js';
import { sbReady, sbSalon, sbSelect, isUuid } from './_supabase.js';

const FEE_PCT = 0.029;   /* Stripe's standard US card rate */
const FEE_FIXED_CENTS = 30;

const MIN_CENTS = 50;         /* Stripe minimum charge */
const MAX_CENTS = 1000000;    /* $10,000 sanity cap per sale */
const MAX_TIP_CENTS = 500000; /* $5,000 tip cap */

/* Gross-up, not flat: charge T such that T - stripeFee(T) = base. A flat
   2.9%+30c on the base under-collects (Stripe takes its cut of the TOTAL),
   which live-tested as the salon netting $1.19 on a $1.20 sale. */
export function cardFeeCents(baseCents) {
  return Math.ceil((baseCents + FEE_FIXED_CENTS) / (1 - FEE_PCT)) - baseCents;
}
/* What the client is charged on top, if anything: never more than 3%. */
export function clientFeeCents(baseCents, passOn) {
  if (!passOn) return 0;
  return Math.max(0, Math.min(cardFeeCents(baseCents), Math.floor(baseCents * 0.03)));
}

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;

  const isGet = req.method === 'GET';
  if (!isGet && req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);

  const body = isGet ? {} : await parseBody(req);
  if (!isGet && !body) return json(400, { error: 'Invalid JSON' }, c.headers);

  const url = new URL(req.url);
  const requestedSlug = isGet ? url.searchParams.get('slug') : body.slug;
  const guard = requireSalonSession(req, requestedSlug, c.headers);
  if (guard.errorResponse) return guard.errorResponse;
  const { session, slug } = guard;

  try {
    const user = session.role === 'admin'
      ? { role: 'admin', email: session.email }
      : ((await getDataStore().get(userKey(slug, session.email), { type: 'json' }))
         || { role: 'stylist', email: session.email });
    let payee = await payeeFor(slug, user);

    /* A stylist who just finished Stripe would otherwise stare at "not set
       up" until something else refreshed the cached flag. Ask Stripe once,
       on the read, and never fail the screen on a Stripe blip. */
    if (isGet && payee.accountId && !payee.chargesEnabled && stripeConfigured(slug)) {
      try {
        const acct = await stripeFetch(`accounts/${payee.accountId}`, undefined, { slug });
        const chargesEnabled = Boolean(acct.charges_enabled);
        const detailsSubmitted = Boolean(acct.details_submitted);
        if (chargesEnabled !== payee.chargesEnabled || detailsSubmitted !== payee.detailsSubmitted) {
          /* Merge — writePayments replaces the whole record, and the salon's
             also holds the deposit and no-show settings. */
          if (payee.own) {
            const cur = (await readStaffPayments(slug, session.email)) || {};
            await writeStaffPayments(slug, session.email, { ...cur, chargesEnabled, detailsSubmitted });
          } else {
            const cur = (await readPayments(slug)) || {};
            await writePayments(slug, { ...cur, chargesEnabled, detailsSubmitted });
          }
          payee = { ...payee, chargesEnabled, detailsSubmitted };
        }
      } catch (e) { /* keep cached status */ }
    }

    const ready = Boolean(stripeConfigured(slug) && payee.accountId && payee.chargesEnabled);
    const salonPay = (await readPayments(slug).catch(() => null)) || {};

    if (isGet) {
      return json(200, {
        ok: true,
        ready,
        connected: Boolean(payee.accountId),
        chargesEnabled: Boolean(payee.chargesEnabled),
        payType: payee.payType,
        own: payee.own,
        passCardFee: salonPay.passCardFee === true,
        canSellProducts: canSellProducts(user)
      }, c.headers);
    }

    if (!ready) {
      return json(400, {
        error: payee.own
          ? 'Finish setting up your own Stripe account on the Checkout screen before taking a payment.'
          : (session.role === 'admin'
            ? 'Finish your Stripe setup on the Payments screen before taking a checkout.'
            : 'Checkout is not set up yet — ask the owner to finish Stripe setup on the Payments screen.')
      }, c.headers);
    }

    /* The browser sends the SERVICE amount only. Retail is priced below from
       the salon's own table, so a tampered price never reaches Stripe. */
    let serviceCents = Math.round(Number(body.amountCents) || 0);
    if (!Number.isFinite(serviceCents) || serviceCents < 0 || serviceCents > MAX_CENTS) {
      return json(400, { error: 'Enter an amount between $0.50 and $10,000.' }, c.headers);
    }

    const wanted = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
    let products = [];
    let productCents = 0;
    if (wanted.length) {
      if (!canSellProducts(user)) {
        return json(403, { error: 'The owner has not switched on product sales for you.' }, c.headers);
      }
      if (!sbReady()) return json(503, { error: 'Products are not available right now.' }, c.headers);
      const salon = await sbSalon(slug);
      if (!salon) return json(404, { error: 'Salon not found.' }, c.headers);

      const ids = [...new Set(wanted.map(i => String((i && i.id) || '')).filter(isUuid))];
      if (!ids.length) return json(400, { error: 'Those products are no longer on your list.' }, c.headers);
      const rows = await sbSelect('product',
        `salon_id=eq.${salon.id}&id=in.(${ids.join(',')})&select=id,name,price,stock_qty,is_active`);
      const byId = new Map(rows.map(r => [r.id, r]));

      for (const it of wanted) {
        const row = byId.get(String((it && it.id) || ''));
        if (!row || row.is_active === false) continue;
        let qty = Math.round(Number(it.qty) || 0);
        if (!Number.isFinite(qty) || qty < 1) continue;
        qty = Math.min(qty, 99);
        const unit = Math.round(Number(row.price) || 0);
        if (unit <= 0) continue;                 /* a $0 product is a setup mistake, not a sale */
        products.push({ id: row.id, name: String(row.name || 'Product').slice(0, 80), unit, qty });
        productCents += unit * qty;
      }
      if (!products.length) {
        return json(400, { error: 'None of those products could be added. Check they still have a price.' }, c.headers);
      }
    }

    let baseCents = serviceCents + productCents;
    if (baseCents < MIN_CENTS || baseCents > MAX_CENTS) {
      return json(400, { error: 'The sale has to come to between $0.50 and $10,000.' }, c.headers);
    }
    let tipCents = Math.round(Number(body.tipCents) || 0);
    if (!Number.isFinite(tipCents) || tipCents < 0) tipCents = 0;
    tipCents = Math.min(tipCents, MAX_TIP_CENTS);

    const feeCents = clientFeeCents(baseCents + tipCents, salonPay.passCardFee === true);
    const totalCents = baseCents + tipCents + feeCents;

    const bookingId = normId(body.bookingId || '') || '';
    const service = String(body.service || '').trim().slice(0, 80);
    const client = String(body.client || '').trim().slice(0, 80);
    const saleId = String(body.saleId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)
      || `${Date.now()}`;

    /* Customer contact, optional — powers the text/email receipt that
       pos-confirm sends after payment. Digits-only phone, loose email. */
    const custPhone = String(body.customerPhone || '').replace(/[^0-9+]/g, '').slice(0, 16);
    const custEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.customerEmail || '').trim())
      ? String(body.customerEmail).trim().slice(0, 120) : '';

    const lineItems = [];
    if (serviceCents > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: serviceCents,
          product_data: {
            name: service || 'Salon service',
            description: client ? `For ${client}` : undefined
          }
        }
      });
    }
    for (const pr of products) {
      lineItems.push({
        quantity: pr.qty,
        price_data: {
          currency: 'usd',
          unit_amount: pr.unit,
          product_data: { name: pr.name }
        }
      });
    }
    if (tipCents > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: tipCents,
          product_data: { name: 'Tip' }
        }
      });
    }
    if (feeCents > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: feeCents,
          product_data: { name: 'Card processing fee' }
        }
      });
    }

    /* What was sold, parked where pos-confirm can find it by saleId. Stripe
       metadata is capped at 500 characters a field, which a real basket
       would blow through; this has no such ceiling. Written BEFORE the
       Stripe session so a paid sale can never point at a missing basket. */
    if (products.length) {
      try {
        await getDataStore().setJSON(`s/${slug}/pos-items/${saleId}`, {
          items: products.map(pr => ({ id: pr.id, name: pr.name, unit: pr.unit, qty: pr.qty })),
          at: Date.now()
        });
      } catch (e) {
        return json(503, { error: 'Could not start the sale just now. Try again in a moment.' }, c.headers);
      }
    }

    /* ---- card reader: charge it on the countertop reader instead of a pay link ---- */
    const readerId = String(body.readerId || '').trim();
    if (readerId) {
      if (!/^tmr_[A-Za-z0-9]+$/.test(readerId)) return json(400, { error: 'Pick a card reader.' }, c.headers);
      const opt = { account: payee.accountId, slug };
      const meta = {
        slug, kind: 'pos', bookingId, saleId,
        baseCents: String(baseCents), tipCents: String(tipCents), feeCents: String(feeCents),
        serviceCents: String(serviceCents), productCents: String(productCents),
        staff: String(session.email || '').slice(0, 120), payType: payee.payType,
        custPhone, custEmail, service
      };
      const pi = await stripeFetch('payment_intents', {
        amount: totalCents, currency: 'usd',
        payment_method_types: ['card_present'], capture_method: 'automatic',
        description: `${service || 'Service'}${client ? ` — ${client}` : ''} (card reader)`,
        metadata: meta
      }, { ...opt, idempotencyKey: `posr_${slug}_${saleId}` });
      try {
        await stripeFetch(`terminal/readers/${readerId}/process_payment_intent`, { payment_intent: pi.id }, opt);
      } catch (e) {
        const busy = /busy|in progress|action/i.test(String(e.message || ''));
        return json(409, { error: busy ? 'That reader is busy with another payment. Finish or cancel it on the reader, then try again.' : ('The reader didn’t respond: ' + e.message) }, c.headers);
      }
      return json(200, { ok: true, reader: true, paymentIntentId: pi.id, readerId, baseCents, tipCents, feeCents, totalCents, serviceCents, productCents }, c.headers);
    }

    /* success/cancel land on the salon's public site: whichever PHONE pays
       (the stylist's or the customer's own, via QR), the person holding it
       should see the salon, never a portal sign-in box. The portal itself
       never navigates away — it polls pos-confirm until the money is in. */
    const siteUrl = `https://salonvine.com/s/${slug}`;

    const checkout = await stripeFetch('checkout/sessions', {
      mode: 'payment',
      line_items: lineItems,
      payment_intent_data: {
        description: `${service || 'Service'}${client ? ` — ${client}` : ''} (in-salon checkout)`,
        metadata: { slug, kind: 'pos', bookingId, saleId }
      },
      metadata: {
        slug, kind: 'pos', bookingId, saleId,
        baseCents: String(baseCents), tipCents: String(tipCents), feeCents: String(feeCents),
        serviceCents: String(serviceCents), productCents: String(productCents),
        staff: String(session.email || '').slice(0, 120),
        payType: payee.payType,
        custPhone, custEmail, service
      },
      ...(custEmail ? { customer_email: custEmail } : {}),
      success_url: `${siteUrl}?checkout=thanks`,
      cancel_url: `${siteUrl}?checkout=cancelled`
    }, {
      account: payee.accountId, slug,
      /* Same sale re-submitted (double-tap, flaky signal) must not create a
         second session with a second idempotent charge attempt. */
      idempotencyKey: `pos_${slug}_${saleId}`
    });

    return json(200, {
      ok: true,
      url: checkout.url,
      sessionId: checkout.id,
      baseCents, tipCents, feeCents, totalCents,
      serviceCents, productCents
    }, c.headers);
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (e && e.status === 400 && msg) {
      return json(502, { error: `Stripe rejected the charge: ${msg}` }, c.headers);
    }
    return json(502, { error: 'Could not start the checkout. Try again in a minute.' }, c.headers);
  }
};
