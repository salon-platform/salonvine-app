/* No-show protection — shared pieces (underscore = never deployed on its own).

   WHAT A SALON CAN SET (owner, Payments screen + Services screen), stored on
   the salon's payments blob s/<slug>/payments next to the Stripe account:
     depositEnabled, depositType, depositAmount   default deposit for every service
     serviceDeposits { "<service name, lowercase>": {type:'none'|'fixed'|'percent', amount} }
                                                  per-service override (fixed = cents, percent = 1-100)
     noShowFeeEnabled, noShowFeeCents             fee for a no-show or late cancel
     cancelWindowHours                            free cancellation up to N hours before (default 24)
     cardOnFile 'off'|'optional'|'required'       saving a card when only the fee applies

   The POLICY always belongs to the salon (the owner sets it). The MONEY goes to
   whoever the appointment is with: an independent stylist's own Stripe account,
   otherwise the salon's — same routing as the existing deposits.

   PER APPOINTMENT, in Netlify Blobs:
     s/<slug>/deposits/<apptId>  {status:'pending'|'paid'|'card_pending'|'card_saved'|'refunded',
                                  account, customer, paymentMethod, cardBrand, cardLast4,
                                  cents, policy:{depositCents, feeCents, windowHours, startsAt}, ...}
     s/<slug>/fees/<apptId>      {status:'charged'|'waived'|'failed', cents, paymentIntent, at, by}
   A snapshot of the policy is saved with the booking, so changing settings
   later never changes the deal a client already agreed to.

   RULES
     - The client sees the deposit, the deadline and the fee BEFORE confirming.
     - Nothing is ever charged automatically except the deposit the client pays
       at booking. The no-show fee is only ever charged by the owner, one click,
       after a confirm step.
     - Cancel before the deadline (client or salon) -> deposit refunded automatically.
     - Cancel after the deadline or no-show -> the salon keeps the deposit, and
       the deposit counts toward the no-show fee (the owner can charge the rest). */

import crypto from 'node:crypto';
import { getDataStore, userKey } from './_lib.js';
import {
  readPayments, readStaffPayments, isIndependent, planAllowsDeposits,
  stripeFetch, stripeConfigured
} from './_stripe.js';
import { sbSelect } from './_supabase.js';

export const DEFAULT_WINDOW_HOURS = 24;
export function depositKey(slug, apptId) { return `s/${slug}/deposits/${apptId}`; }
export function feeKey(slug, apptId) { return `s/${slug}/fees/${apptId}`; }

export async function readDeposit(slug, apptId) {
  return getDataStore().get(depositKey(slug, apptId), { type: 'json' }).catch(() => null);
}
export async function writeDeposit(slug, apptId, rec) {
  await getDataStore().setJSON(depositKey(slug, apptId), { ...rec, updatedAt: Date.now() });
}
export async function readFee(slug, apptId) {
  return getDataStore().get(feeKey(slug, apptId), { type: 'json' }).catch(() => null);
}
export async function writeFee(slug, apptId, rec) {
  await getDataStore().setJSON(feeKey(slug, apptId), { ...rec, updatedAt: Date.now() });
}

export function svcKey(name) { return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80); }
const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d; };

/* The salon's settings, cleaned up. */
export function policySettings(p) {
  p = p || {};
  const rules = {};
  const src = (p.serviceDeposits && typeof p.serviceDeposits === 'object') ? p.serviceDeposits : {};
  for (const k of Object.keys(src).slice(0, 200)) {
    const r = src[k] || {};
    const type = ['none', 'fixed', 'percent'].indexOf(r.type) !== -1 ? r.type : null;
    if (!type) continue;
    rules[svcKey(k)] = {
      type,
      amount: type === 'percent' ? clampInt(r.amount, 0, 100, 0) : type === 'fixed' ? clampInt(r.amount, 0, 100000, 0) : 0
    };
  }
  return {
    depositEnabled: !!p.depositEnabled,
    depositType: p.depositType === 'percent' ? 'percent' : 'fixed',
    depositAmount: Number(p.depositAmount) || 0,
    serviceDeposits: rules,
    noShowFeeEnabled: !!p.noShowFeeEnabled && Number(p.noShowFeeCents) > 0,
    noShowFeeCents: clampInt(p.noShowFeeCents, 0, 100000, 0),
    windowHours: clampInt(p.cancelWindowHours === undefined ? DEFAULT_WINDOW_HOURS : p.cancelWindowHours, 0, 168, DEFAULT_WINDOW_HOURS),
    cardOnFile: ['off', 'optional', 'required'].indexOf(p.cardOnFile) !== -1 ? p.cardOnFile : 'optional'
  };
}

function ruleCents(type, amount, priceCents) {
  if (type === 'fixed') return Math.max(0, Math.round(Number(amount) || 0));
  if (type === 'percent') {
    const base = Number(priceCents) || 0;
    return base > 0 ? Math.round(base * Math.min(Number(amount) || 0, 100) / 100) : 0;
  }
  return 0;
}

/* Deposit for a booking of these services ([{name, priceCents}]).
   A service with its own rule uses it (per service). Services without a rule
   share the salon-wide default: a set amount once per booking, or a percent
   of their combined price. Under Stripe's 50c minimum -> no deposit. */
export function depositForServices(settings, services) {
  let total = 0, defaultPrice = 0, defaultCount = 0;
  for (const s of services || []) {
    const rule = settings.serviceDeposits[svcKey(s.name)];
    if (rule) { total += ruleCents(rule.type, rule.amount, s.priceCents); continue; }
    defaultCount++; defaultPrice += Number(s.priceCents) || 0;
  }
  if (defaultCount && settings.depositEnabled) {
    total += settings.depositType === 'fixed'
      ? ruleCents('fixed', settings.depositAmount, 0)
      : ruleCents('percent', settings.depositAmount, defaultPrice);
  }
  if (total < 50) return 0;
  return Math.min(total, 100000);
}

/* Everything the booking page and the deposit step need to know about one
   booking: amounts, the deadline, whether a card is needed, and which
   Stripe account the money goes to. Any setup gap resolves to "no
   protection" rather than an error — a client is never blocked by it. */
export async function computePolicy({ slug, registry, salon, serviceIds, stylistId }) {
  const none = { active: false, depositCents: 0, feeCents: 0, windowHours: DEFAULT_WINDOW_HOURS, card: 'off' };
  if (!registry || !salon || !planAllowsDeposits(registry.plan) || !stripeConfigured(slug)) return none;

  const salonPay = (await readPayments(slug)) || {};
  const settings = policySettings(salonPay);
  if (!settings.depositEnabled && !settings.noShowFeeEnabled
      && !Object.values(settings.serviceDeposits).some(r => r.type !== 'none')) {
    return { ...none, windowHours: settings.windowHours };
  }

  /* who is it with -> whose account */
  let account = salonPay.connectAccountId || '', chargesEnabled = !!salonPay.chargesEnabled;
  let payType = 'commission', stylistEmail = '', stylistName = '';
  if (stylistId) {
    const st = (await sbSelect('stylist', `id=eq.${encodeURIComponent(stylistId)}&salon_id=eq.${salon.id}&select=email,name&limit=1`).catch(() => []))[0];
    stylistEmail = String((st && st.email) || '').toLowerCase();
    stylistName = (st && st.name) || '';
    if (stylistEmail) {
      const user = await getDataStore().get(userKey(slug, stylistEmail), { type: 'json' }).catch(() => null);
      if (user && user.role !== 'admin' && isIndependent(user)) {
        const mine = (await readStaffPayments(slug, stylistEmail)) || {};
        payType = 'independent';
        account = mine.connectAccountId || '';
        chargesEnabled = !!mine.chargesEnabled;
      }
    }
  }
  if (!account || !chargesEnabled) return { ...none, windowHours: settings.windowHours };

  /* the services, at this stylist's price when she has her own */
  const ids = (serviceIds || []).map(String).filter(x => /^[0-9a-f-]{8,40}$/i.test(x)).slice(0, 20);
  let services = [];
  if (ids.length) {
    const rows = await sbSelect('service', `id=in.(${ids.join(',')})&salon_id=eq.${salon.id}&select=id,name,price_cents`).catch(() => []);
    let own = {};
    if (stylistId) {
      const ss = await sbSelect('stylist_service', `stylist_id=eq.${encodeURIComponent(stylistId)}&service_id=in.(${ids.join(',')})&select=service_id,price_cents`).catch(() => []);
      for (const r of ss) if (r.price_cents != null) own[r.service_id] = r.price_cents;
    }
    services = rows.map(r => ({ id: r.id, name: r.name, priceCents: own[r.id] != null ? own[r.id] : r.price_cents }));
  }

  const depositCents = depositForServices(settings, services);
  const feeCents = settings.noShowFeeEnabled ? settings.noShowFeeCents : 0;
  const card = depositCents ? 'required' : (feeCents ? settings.cardOnFile : 'off');
  return {
    active: !!(depositCents || (feeCents && card !== 'off')),
    depositCents, feeCents, windowHours: settings.windowHours, card,
    account, payType, stylistEmail, stylistName,
    services: services.map(s => s.name)
  };
}

/* ---------------- plain-language policy ---------------- */
export function money(cents) {
  const n = (Number(cents) || 0) / 100;
  return '$' + (Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2));
}
export function deadlineText(startsAt, windowHours, tz) {
  if (!startsAt) return '';
  const d = new Date(Date.parse(startsAt) - windowHours * 3600 * 1000);
  try {
    return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz || 'America/Detroit' });
  } catch (e) { return d.toISOString(); }
}
/* Lines a client reads before confirming, in the confirmation and in reminders. */
export function policyLines(pol, opts) {
  opts = opts || {};
  if (!pol || !(pol.depositCents || pol.feeCents)) return [];
  const w = pol.windowHours;
  const deadline = opts.startsAt ? deadlineText(opts.startsAt, w, opts.tz) : '';
  const lines = [];
  if (pol.depositCents) lines.push(`A ${money(pol.depositCents)} deposit is paid when you book. It comes off your bill at the appointment.`);
  lines.push(w > 0
    ? `Free cancellation up to ${w} hour${w === 1 ? '' : 's'} before your appointment${deadline ? ` (until ${deadline})` : ''}${pol.depositCents ? ' — your deposit is refunded in full' : ''}.`
    : 'Please cancel as early as you can.');
  if (pol.feeCents) {
    lines.push(`Cancel later than that or miss the appointment, and the salon may charge a ${money(pol.feeCents)} no-show fee`
      + (pol.depositCents ? ` (your ${money(pol.depositCents)} deposit counts toward it).` : ' to the card you save.'));
  } else if (pol.depositCents) {
    lines.push('Cancel later than that or miss the appointment, and the salon keeps the deposit.');
  }
  if (pol.depositCents || (pol.feeCents && pol.card !== 'off')) {
    lines.push('Your card is held securely by Stripe — the salon never sees the number. '
      + (pol.depositCents
        ? `It is charged the ${money(pol.depositCents)} deposit now` + (pol.feeCents ? `, and charged again only if you no-show or cancel late (up to the ${money(pol.feeCents)} fee in total). ` : '. ')
        : `Nothing is charged now. It is charged only if you no-show or cancel late (the ${money(pol.feeCents)} fee). `)
      + 'Nothing else is ever charged to it.');
  }
  return lines;
}

/* ---------------- timing ---------------- */
export function freeWindowOpen(startsAt, windowHours, now) {
  const start = Date.parse(startsAt);
  if (!Number.isFinite(start)) return false;
  return (now || Date.now()) <= start - (Number(windowHours) || 0) * 3600 * 1000;
}

/* ---------------- refunds ---------------- */
export async function refundDeposit(slug, apptId, reason) {
  const dep = await readDeposit(slug, apptId);
  if (!dep || dep.status !== 'paid' || !dep.paymentIntent) return { ok: false, skipped: true };
  const r = await stripeFetch('refunds', {
    payment_intent: dep.paymentIntent,
    metadata: { slug, bookingId: apptId, reason: String(reason || '').slice(0, 80) }
  }, { account: dep.account, slug, idempotencyKey: `deprefund_${dep.paymentIntent}` });
  await writeDeposit(slug, apptId, {
    ...dep, status: 'refunded', refundId: r.id || '', refundedAt: Date.now(), refundReason: String(reason || '')
  });
  return { ok: true, refundId: r.id };
}

/* ---------------- the client's cancel link ----------------
   Signed with the app secret but in its own namespace, so it can never be
   mistaken for (or used as) a login session. It only names one appointment. */
function cancelSig(data) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET not configured');
  return crypto.createHmac('sha256', secret).update('client-cancel:' + data).digest('hex').slice(0, 32);
}
export function cancelToken(slug, apptId) {
  const data = Buffer.from(JSON.stringify({ s: slug, a: apptId })).toString('base64url');
  return `${data}.${cancelSig(data)}`;
}
export function readCancelToken(t) {
  const [data, sig] = String(t || '').split('.');
  if (!data || !sig) return null;
  let expected;
  try { expected = cancelSig(data); } catch (e) { return null; }
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const p = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')); return (p && p.s && p.a) ? { slug: p.s, apptId: p.a } : null; }
  catch (e) { return null; }
}
/* The booking page, opened to pick a new time for this one appointment. */
export function rescheduleUrl(slug, apptId) {
  return `https://salonvine.com/s/${encodeURIComponent(slug)}?reschedule=${encodeURIComponent(cancelToken(slug, apptId))}#book`;
}
export function cancelUrl(slug, apptId) {
  return `https://app.salonvine.com/api/client-cancel?t=${encodeURIComponent(cancelToken(slug, apptId))}`;
}
