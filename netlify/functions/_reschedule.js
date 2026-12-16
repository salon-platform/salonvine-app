/* Moving an appointment to a new time (and/or a different stylist).

   Used by the owner portal (booking-reschedule.js) and by the client's own
   "Change my time" link (client-reschedule.js). One place does the checks
   so both paths behave the same:
     - only upcoming pending/confirmed appointments move
     - the new time can't overlap another booking, time off or a closure
     - the day-before reminder moves with the appointment
     - the client gets a plain "your appointment moved" email (optional) */

import { relayMail, getDataStore } from './_lib.js';
import { sbSelect, sbWrite, sbRpc } from './_supabase.js';
import { cancelUrl, readDeposit, writeDeposit } from './_noshow.js';

const LIVE = ['pending', 'confirmed'];

/* "2026-12-18" + "14:30" in a time zone -> ISO instant. */
export function zonedToIso(date, time, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(time || ''));
  if (!m || !t) return null;
  const y = +m[1], mo = +m[2], d = +m[3], h = +t[1], mi = +t[2];
  if (h > 23 || mi > 59) return null;
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  /* two passes settle DST edges */
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'America/Detroit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(guess)).reduce((o, p) => (o[p.type] = p.value, o), {});
    const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
    guess += Date.UTC(y, mo - 1, d, h, mi) - shown;
  }
  return new Date(guess).toISOString();
}

export function whenText(iso, tz) {
  try {
    return new Date(iso).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz || 'America/Detroit' });
  } catch (e) { return String(iso); }
}

export async function loadAppointment(salon, apptId) {
  const rows = await sbSelect('appointment', `id=eq.${encodeURIComponent(apptId)}&salon_id=eq.${salon.id}&limit=1`
    + '&select=id,status,starts_at,ends_at,stylist_id,client:client_id(name,email,phone),stylist:stylist_id(id,name,email),appointment_service(sequence,service_id,service:service_id(name))');
  const a = rows[0];
  if (!a) return null;
  a.serviceIds = (a.appointment_service || []).sort((x, y) => (x.sequence || 0) - (y.sequence || 0)).map(x => x.service_id).filter(Boolean);
  a.serviceText = (a.appointment_service || []).sort((x, y) => (x.sequence || 0) - (y.sequence || 0))
    .map(x => x.service && x.service.name).filter(Boolean).join(' + ') || 'Appointment';
  return a;
}

/* What would stop this time? '' when it's free. */
async function conflictAt(salon, stylistId, startIso, endIso, exceptId) {
  const s = encodeURIComponent(startIso), e = encodeURIComponent(endIso);
  const [clash, off, closed] = await Promise.all([
    sbSelect('appointment', `stylist_id=eq.${stylistId}&id=neq.${exceptId}&status=in.(pending,confirmed)&starts_at=lt.${e}&ends_at=gt.${s}&select=id&limit=1`),
    sbSelect('time_off', `stylist_id=eq.${stylistId}&starts_at=lt.${e}&ends_at=gt.${s}&select=id&limit=1`).catch(() => []),
    sbSelect('salon_closure', `salon_id=eq.${salon.id}&starts_at=lt.${e}&ends_at=gt.${s}&select=id&limit=1`).catch(() => [])
  ]);
  if (clash.length) return 'There is already a booking at that time.';
  if (off.length) return 'That stylist is off at that time.';
  if (closed.length) return 'The salon is closed at that time.';
  return '';
}

/* Is this start one of the real openings the public booking page offers?
   (Clients can only move to those; the owner may override.) */
export async function isOpenSlot(salon, appt, stylistId, startIso, tz) {
  const day = new Date(startIso).toLocaleDateString('en-CA', { timeZone: tz || 'America/Detroit' });
  const slots = await sbRpc('sv_slots', { p_salon_id: salon.id, p_from: day, p_to: day, p_service_ids: appt.serviceIds, p_stylist_id: stylistId || null }).catch(() => null);
  if (!Array.isArray(slots)) return false;
  const want = Date.parse(startIso);
  return slots.some(x => Date.parse(x.starts_at) === want && (!stylistId || x.stylist_id === stylistId));
}

/* Pending reminder emails/texts for this appointment move by the same
   amount the appointment moved; anything already sent stays sent. */
async function moveReminders(apptId, shiftMs, newStartIso) {
  const rows = await sbSelect('outbox', `ref_id=eq.${apptId}&status=eq.pending&select=id,template,to_address,send_after&limit=50`).catch(() => []);
  for (const r of rows) {
    if (!/remind/i.test(String(r.template || ''))) continue;
    let when = new Date(Date.parse(r.send_after) + shiftMs);
    const latest = Date.parse(newStartIso) - 2 * 3600 * 1000;
    if (when.getTime() > latest) when = new Date(latest);
    if (when.getTime() < Date.now()) when = new Date(Date.now() + 60 * 1000);
    try {
      /* re-queue through the database so the letter is written with the new time */
      await sbRpc('sv_queue', { p_template: r.template, p_appt: apptId, p_to: r.to_address, p_when: when.toISOString() });
      await sbWrite('outbox', 'delete', `id=eq.${r.id}&status=eq.pending`);
    } catch (e) {
      /* fall back to just moving the send time */
      await sbWrite('outbox', 'update', `id=eq.${r.id}&status=eq.pending`, { send_after: when.toISOString() }).catch(() => {});
    }
  }
}

/* Move it. Returns {ok, startsAt, endsAt, stylist} or {ok:false, error}. */
export async function rescheduleAppointment({ slug, salon, appt, startIso, stylistId, minutes, notify, by, salonName }) {
  if (LIVE.indexOf(appt.status) === -1) return { ok: false, error: 'Only upcoming bookings can be moved.' };
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return { ok: false, error: 'Pick a new date and time.' };
  if (start < Date.now() - 5 * 60 * 1000) return { ok: false, error: 'Pick a time that hasn\'t passed yet.' };
  const oldStart = Date.parse(appt.starts_at), oldEnd = Date.parse(appt.ends_at);
  let len = Number(minutes) > 0 ? Math.round(Number(minutes)) * 60000 : (oldEnd - oldStart);
  if (!Number.isFinite(len) || len < 5 * 60000) len = 30 * 60000;
  len = Math.min(len, 12 * 3600000);
  const endIso = new Date(start + len).toISOString();
  const target = stylistId || appt.stylist_id;
  const sty = (await sbSelect('stylist', `id=eq.${target}&salon_id=eq.${salon.id}&select=id,name,email`))[0];
  if (!sty) return { ok: false, error: 'That team member is not in this salon.' };
  if (start === oldStart && endIso === new Date(oldEnd).toISOString() && target === appt.stylist_id) {
    return { ok: false, error: 'That\'s the same time it\'s already booked for.' };
  }
  const why = await conflictAt(salon, target, new Date(start).toISOString(), endIso, appt.id);
  if (why) return { ok: false, error: why };

  try {
    await sbWrite('appointment', 'update', `id=eq.${appt.id}&salon_id=eq.${salon.id}`,
      { starts_at: new Date(start).toISOString(), ends_at: endIso, stylist_id: target });
  } catch (e) {
    const m = String(e.message || '');
    if (/exclu|overlap|conflict|23P01/i.test(m)) return { ok: false, error: 'There is already a booking at that time.' };
    throw e;
  }

  await moveReminders(appt.id, start - oldStart, new Date(start).toISOString()).catch(e => console.error('reschedule: reminders not moved', e.message));

  /* keep the no-show record in step (the free-cancel deadline follows the new time) */
  try {
    const dep = await readDeposit(slug, appt.id);
    if (dep) await writeDeposit(slug, appt.id, { ...dep, startsAt: new Date(start).toISOString(), rescheduledAt: Date.now(), rescheduledBy: by || '' });
  } catch (e) { /* never blocks the move */ }

  /* history for the owner */
  try {
    const key = `s/${slug}/reschedules/${appt.id}`;
    const store = getDataStore();
    const cur = (await store.get(key, { type: 'json' })) || { moves: [] };
    cur.moves.push({ at: Date.now(), by: by || '', from: appt.starts_at, to: new Date(start).toISOString(), stylistFrom: appt.stylist_id, stylistTo: target });
    await store.setJSON(key, cur);
  } catch (e) { /* best-effort */ }

  const tz = salon.timezone || 'America/Detroit';
  const newWhen = whenText(new Date(start).toISOString(), tz);
  const email = appt.client && appt.client.email;
  let notified = false;
  if (notify && email) {
    const name = (appt.client && appt.client.name) || 'there';
    const r = await relayMail({
      to: email,
      subject: `${salonName || salon.name}: your appointment has moved to ${newWhen}`,
      text: `Hi ${name.split(' ')[0]},\n\nYour ${appt.serviceText} at ${salonName || salon.name} is now:\n\n  ${newWhen}\n  with ${sty.name}\n\n`
        + (salon.address ? `${salon.address}\n\n` : '')
        + `Need to change it again or cancel? ${cancelUrl(slug, appt.id)}\n\n— ${salonName || salon.name} (sent by Salon Vine)`
    }).catch(() => null);
    notified = !!(r && r.ok !== false);
  }
  return { ok: true, startsAt: new Date(start).toISOString(), endsAt: endIso, stylist: sty.name, stylistId: sty.id, when: newWhen, notified };
}
