/* "Cancel my appointment" — the link in a client's confirmation and reminder.

   GET  ?t=<signed link>  -> a small page: the appointment, what cancelling
                             will mean for the deposit, and one button.
   POST t=<signed link>   -> cancels it. Before the salon's free-cancellation
                             deadline the deposit is refunded automatically
                             through Stripe. After the deadline nothing is
                             refunded and the salon is told it was a late
                             cancel, so the owner can decide about a fee.

   The link names exactly one appointment and is signed (see _noshow.js), so
   nobody can cancel someone else's booking by guessing. No login needed. */

import { getSalonRegistry, relayMail } from './_lib.js';
import { sbReady, sbSalon, sbSelect, sbWrite } from './_supabase.js';
import {
  readCancelToken, readDeposit, writeDeposit, refundDeposit, freeWindowOpen,
  policySettings, deadlineText, money, rescheduleUrl
} from './_noshow.js';
import { readPayments } from './_stripe.js';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function page(title, inner, status) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
:root{--ink:#211d1a;--soft:#6b625a;--bg:#faf6f0;--card:#fff;--line:#e7dfd4;--accent:#8a6d55;--warn:#9a3b2a}
@media (prefers-color-scheme:dark){:root{--ink:#f1ebe4;--soft:#b6aca2;--bg:#171412;--card:#211d1a;--line:#3a332d;--accent:#d2ad8c;--warn:#f0a08e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.w{max-width:480px;margin:48px auto;padding:0 16px}.c{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:26px}
h1{font-size:1.35rem;margin:0 0 6px}p{margin:10px 0}.s{color:var(--soft);font-size:.92rem}
.box{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:16px 0;font-size:.95rem}
.box.warn{border-color:var(--warn)}.box b{display:block;margin-bottom:2px}
button{width:100%;padding:14px;border:0;border-radius:10px;background:var(--ink);color:var(--bg);font:600 1rem inherit;cursor:pointer;margin-top:8px}
button:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
a{color:var(--accent)}
a.alt{display:block;text-align:center;padding:13px;border:1px solid var(--line);border-radius:10px;text-decoration:none;font-weight:600;margin-top:8px}
</style></head><body><div class="w"><div class="c">${inner}</div>
<p class="s" style="text-align:center;margin-top:14px">Booked through Salon Vine</p></div></body></html>`;
  return new Response(html, { status: status || 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function load(t) {
  const tok = readCancelToken(t);
  if (!tok || !sbReady()) return { err: 'This cancel link isn\'t valid. Please call or text the salon.' };
  const [registry, salon] = await Promise.all([getSalonRegistry(tok.slug), sbSalon(tok.slug)]);
  if (!salon) return { err: 'We couldn\'t find this salon.' };
  const rows = await sbSelect('appointment', `id=eq.${encodeURIComponent(tok.apptId)}&salon_id=eq.${salon.id}&limit=1`
    + '&select=id,status,starts_at,client:client_id(name),stylist:stylist_id(name,email),appointment_service(sequence,service:service_id(name))');
  const appt = rows[0];
  if (!appt) return { err: 'We couldn\'t find this appointment. It may have been removed by the salon.' };
  const dep = await readDeposit(tok.slug, appt.id);
  const settings = policySettings((await readPayments(tok.slug)) || {});
  const windowHours = dep && dep.policy ? dep.policy.windowHours : settings.windowHours;
  const feeCents = dep && dep.policy ? dep.policy.feeCents : 0;
  const services = (appt.appointment_service || []).sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
    .map(x => x.service && x.service.name).filter(Boolean).join(' + ') || 'Appointment';
  const tz = salon.timezone || 'America/Detroit';
  let when = appt.starts_at;
  try {
    when = new Date(appt.starts_at).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz });
  } catch (e) {}
  return {
    slug: tok.slug, registry, salon, appt, dep, windowHours, feeCents, services, when, tz,
    salonName: (registry && registry.name) || salon.name || 'the salon',
    free: freeWindowOpen(appt.starts_at, windowHours),
    paidDeposit: dep && dep.status === 'paid' ? (dep.cents || 0) : 0
  };
}

export default async (req) => {
  let t = '';
  if (req.method === 'POST') {
    try { const f = await req.formData(); t = String(f.get('t') || ''); } catch (e) { t = ''; }
  } else if (req.method === 'GET') {
    t = new URL(req.url).searchParams.get('t') || '';
  } else {
    return page('Not allowed', '<h1>Not allowed</h1>', 405);
  }

  let d;
  try { d = await load(t); } catch (e) { d = { err: 'Something went wrong. Please try again, or call the salon.' }; }
  if (d.err) return page('Cancel appointment', `<h1>Hmm.</h1><p>${esc(d.err)}</p>`, 404);

  const head = `<p class="s">${esc(d.salonName)}</p><h1>${esc(d.services)}</h1><p>${esc(d.when)}${d.appt.stylist && d.appt.stylist.name ? ' · with ' + esc(d.appt.stylist.name.split(' ')[0]) : ''}</p>`;
  const st = d.appt.status;
  if (['cancelled', 'declined', 'expired'].indexOf(st) !== -1) {
    return page('Already cancelled', head + '<div class="box"><b>This appointment is already cancelled.</b>'
      + (d.dep && d.dep.status === 'refunded' ? `Your ${money(d.dep.cents)} deposit was refunded to your card.` : 'Nothing more to do.') + '</div>');
  }
  if (st === 'completed' || st === 'no_show' || Date.parse(d.appt.starts_at) < Date.now()) {
    return page('Can\'t cancel', head + '<div class="box">This appointment has already passed, so it can\'t be cancelled online. Please contact the salon.</div>');
  }

  const deadline = deadlineText(d.appt.starts_at, d.windowHours, d.tz);
  const what = d.free
    ? `<div class="box"><b>Free cancellation</b>You're cancelling before the deadline (${esc(deadline)}).`
      + (d.paidDeposit ? ` Your ${money(d.paidDeposit)} deposit will be refunded to your card — it usually shows in 5–10 days.` : '') + '</div>'
    : `<div class="box warn"><b>This is a late cancellation</b>The free-cancellation deadline was ${esc(deadline)}.`
      + (d.paidDeposit ? ` The salon keeps your ${money(d.paidDeposit)} deposit` : ' ')
      + (d.feeCents ? `${d.paidDeposit ? ', and' : 'The salon'} may charge the ${money(d.feeCents)} late-cancel fee to your saved card` + (d.paidDeposit ? ' (your deposit counts toward it)' : '') + '.' : (d.paidDeposit ? '.' : ' Please let the salon know as soon as you can.'))
      + '</div>';

  if (req.method === 'GET') {
    return page('Cancel appointment', head + what
      + `<a class="alt" href="${esc(rescheduleUrl(d.slug, d.appt.id))}">Change to a different time instead</a>`
      + `<form method="post" onsubmit="return confirm('Cancel this appointment?')"><input type="hidden" name="t" value="${esc(t)}"><button type="submit">Cancel my appointment</button></form>`);
  }

  /* ---- POST: do it ---- */
  try {
    await sbWrite('appointment', 'update', `id=eq.${d.appt.id}&salon_id=eq.${d.salon.id}`,
      { status: d.appt.status === 'pending' ? 'declined' : 'cancelled' });
  } catch (e) {
    return page('Couldn\'t cancel', head + '<div class="box warn">We couldn\'t cancel that just now. Please try again in a minute, or call the salon.</div>', 502);
  }

  let refunded = false;
  if (d.free && d.paidDeposit) {
    try { const r = await refundDeposit(d.slug, d.appt.id, 'client cancelled in time'); refunded = !!r.ok; }
    catch (e) { console.error('client-cancel refund failed', e.message); }
  }
  if (d.dep) {
    const fresh = (await readDeposit(d.slug, d.appt.id)) || d.dep;
    await writeDeposit(d.slug, d.appt.id, { ...fresh, cancelledBy: 'client', cancelledAt: Date.now(), lateCancel: !d.free });
  }

  /* tell the salon (and the stylist) */
  try {
    const client = (d.appt.client && d.appt.client.name) || 'A client';
    const to = [];
    const ownerEmail = d.salon.owner_email || (d.registry && (d.registry.ownerEmail || d.registry.email));
    if (ownerEmail) to.push(ownerEmail);
    const se = d.appt.stylist && d.appt.stylist.email;
    if (se && to.indexOf(se) === -1) to.push(se);
    const line = d.free
      ? (refunded ? `It was before the free-cancellation deadline, so their ${money(d.paidDeposit)} deposit was refunded automatically.`
        : d.paidDeposit ? `It was before the free-cancellation deadline, but the automatic refund of their ${money(d.paidDeposit)} deposit DIDN'T go through — please refund it from Payments in your portal.`
        : 'It was before the free-cancellation deadline.')
      : `It was a LATE cancellation (after ${deadline}).` + (d.paidDeposit ? ` You keep the ${money(d.paidDeposit)} deposit.` : '')
        + (d.feeCents && d.dep && d.dep.paymentMethod ? ` You can charge the late-cancel fee from the appointment in your portal.` : '');
    for (const addr of to) {
      await relayMail({
        to: addr,
        subject: `Cancelled — ${client}, ${d.when}`,
        text: `${client} cancelled their appointment online:\n\n  ${d.services}\n  ${d.when}\n\n${line}\n\nYour calendar: https://app.salonvine.com/p/${d.slug}`
      });
    }
  } catch (e) { /* never undo a cancel over an email */ }

  return page('Appointment cancelled', head + '<div class="box"><b>Your appointment is cancelled.</b>'
    + (refunded ? `Your ${money(d.paidDeposit)} deposit is on its way back to your card — it usually shows in 5–10 days.`
      : (d.free && d.paidDeposit ? 'We couldn\'t refund the deposit automatically — the salon has been told and will sort it out.' : 'The salon has been told.'))
    + '</div>' + `<p class="s">Want a new time? <a href="https://salonvine.com/s/${esc(d.slug)}">Book again</a>.</p>`);
};
