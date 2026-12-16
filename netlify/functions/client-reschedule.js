/* "Change my time" — from the link in a client's confirmation / reminder.

   GET  ?t=<signed link>  -> JSON the booking page uses to offer new times:
        {ok, slug, canMove, reason, appt:{services, serviceIds, stylistId, stylist, startsAt, when}}
   POST {t, startsAt, stylistId?} -> moves it to one of the real openings.

   Same signed link as cancelling (see _noshow.js). A client can move her own
   booking until the salon's free-cancellation deadline; after that she's
   asked to contact the salon, so moving can't be used to dodge a late fee. */

import { cors, json, parseBody, getSalonRegistry, relayMail } from './_lib.js';
import { sbReady, sbSalon, isUuid } from './_supabase.js';
import { readCancelToken, readDeposit, policySettings, freeWindowOpen, deadlineText } from './_noshow.js';
import { readPayments } from './_stripe.js';
import { loadAppointment, rescheduleAppointment, isOpenSlot, whenText } from './_reschedule.js';

async function load(t) {
  const tok = readCancelToken(t);
  if (!tok || !sbReady()) return { err: 'This link isn’t valid. Please call or text the salon.' };
  const salon = await sbSalon(tok.slug);
  if (!salon) return { err: 'We couldn’t find this salon.' };
  const appt = await loadAppointment(salon, tok.apptId);
  if (!appt) return { err: 'We couldn’t find this appointment. It may have been removed by the salon.' };
  const dep = await readDeposit(tok.slug, appt.id).catch(() => null);
  const settings = policySettings((await readPayments(tok.slug).catch(() => null)) || {});
  const windowHours = dep && dep.policy ? dep.policy.windowHours : (settings.depositEnabled || settings.noShowFeeEnabled ? settings.windowHours : 0);
  const tz = salon.timezone || 'America/Detroit';
  let canMove = true, reason = '';
  if (['pending', 'confirmed'].indexOf(appt.status) === -1) { canMove = false; reason = 'This appointment is no longer active.'; }
  else if (Date.parse(appt.starts_at) < Date.now()) { canMove = false; reason = 'This appointment has already passed.'; }
  else if (windowHours && !freeWindowOpen(appt.starts_at, windowHours)) {
    canMove = false; reason = `Online changes closed at ${deadlineText(appt.starts_at, windowHours, tz)}. Please call or text the salon to change it.`;
  }
  return { tok, salon, appt, tz, canMove, reason };
}

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  try {
    if (req.method === 'GET') {
      const d = await load(new URL(req.url).searchParams.get('t') || '');
      if (d.err) return json(404, { error: d.err }, c.headers);
      return json(200, {
        ok: true, slug: d.salon.slug, canMove: d.canMove, reason: d.reason,
        appt: { services: d.appt.serviceText, serviceIds: d.appt.serviceIds, stylistId: d.appt.stylist_id,
                stylist: (d.appt.stylist && d.appt.stylist.name) || '', startsAt: d.appt.starts_at, when: whenText(d.appt.starts_at, d.tz) }
      }, c.headers);
    }
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
    const body = await parseBody(req);
    if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);
    const d = await load(body.t);
    if (d.err) return json(404, { error: d.err }, c.headers);
    if (!d.canMove) return json(409, { error: d.reason }, c.headers);
    const startIso = new Date(String(body.startsAt || '')).toISOString();
    const stylistId = body.stylistId && isUuid(body.stylistId) ? body.stylistId : d.appt.stylist_id;
    if (!(await isOpenSlot(d.salon, d.appt, stylistId, startIso, d.tz))) {
      return json(409, { error: 'That time was just taken — please pick another.' }, c.headers);
    }
    const registry = await getSalonRegistry(d.salon.slug).catch(() => null);
    const salonName = (registry && registry.name) || d.salon.name;
    const oldWhen = whenText(d.appt.starts_at, d.tz);
    const r = await rescheduleAppointment({ slug: d.salon.slug, salon: d.salon, appt: d.appt, startIso, stylistId, notify: true, by: 'client', salonName });
    if (!r.ok) return json(409, { error: r.error }, c.headers);
    /* tell the salon and the stylist(s) */
    try {
      const to = [];
      const owner = d.salon.owner_email || (registry && (registry.ownerEmail || registry.email));
      if (owner) to.push(owner);
      const se = d.appt.stylist && d.appt.stylist.email;
      if (se && to.indexOf(se) === -1) to.push(se);
      const client = (d.appt.client && d.appt.client.name) || 'A client';
      await Promise.all(to.map(addr => relayMail({
        to: addr,
        subject: `${client} moved their appointment to ${r.when}`,
        text: `${client} changed their ${d.appt.serviceText} online.\n\n  Was: ${oldWhen}\n  Now: ${r.when} with ${r.stylist}\n\nIt's already updated on your calendar: https://app.salonvine.com/p/${d.salon.slug}\n\n— Salon Vine`
      }).catch(() => null)));
    } catch (e) { /* best-effort */ }
    return json(200, { ok: true, when: r.when, stylist: r.stylist, startsAt: r.startsAt }, c.headers);
  } catch (e) {
    return json(500, { error: 'Something went wrong. Please try again, or call the salon.' }, c.headers);
  }
};
