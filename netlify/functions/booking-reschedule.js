/* Owner (or the assigned stylist) moves a booking to a new date/time/stylist.
   POST {slug, id, date:'2026-12-18', time:'14:30', stylistId?, minutes?, notify}
   -> {ok, startsAt, endsAt, stylist, when, notified} */

import { cors, json, parseBody, requireSalonSession, getSalonRegistry } from './_lib.js';
import { sbReady, sbSalon, isUuid } from './_supabase.js';
import { loadAppointment, rescheduleAppointment, zonedToIso } from './_reschedule.js';

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
  if (!sbReady()) return json(503, { error: 'Rescheduling is not switched on yet.' }, c.headers);
  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);
  const auth = requireSalonSession(req, body.slug, c.headers);
  if (auth.errorResponse) return auth.errorResponse;
  const { session, slug } = auth;
  const id = String(body.id || '');
  if (!isUuid(id)) return json(400, { error: 'Only calendar bookings can be moved.' }, c.headers);
  try {
    const salon = await sbSalon(slug);
    if (!salon) return json(404, { error: 'Salon not found.' }, c.headers);
    const appt = await loadAppointment(salon, id);
    if (!appt) return json(404, { error: 'Booking not found.' }, c.headers);
    const isOwner = session.role === 'admin';
    const mine = String((appt.stylist && appt.stylist.name) || '').toLowerCase() === String(session.name || '').toLowerCase();
    if (!isOwner && !mine) return json(403, { error: 'Not your booking.' }, c.headers);
    if (!isOwner && body.stylistId && body.stylistId !== appt.stylist_id) return json(403, { error: 'Only the owner can move a booking to someone else.' }, c.headers);
    const startIso = zonedToIso(String(body.date || ''), String(body.time || ''), salon.timezone || 'America/Detroit');
    if (!startIso) return json(400, { error: 'Pick a new date and time.' }, c.headers);
    const registry = await getSalonRegistry(slug).catch(() => null);
    const r = await rescheduleAppointment({
      slug, salon, appt, startIso,
      stylistId: body.stylistId && isUuid(body.stylistId) ? body.stylistId : null,
      minutes: body.minutes, notify: !!body.notify, by: session.email,
      salonName: (registry && registry.name) || salon.name
    });
    if (!r.ok) return json(409, { error: r.error }, c.headers);
    return json(200, r, c.headers);
  } catch (e) {
    return json(500, { error: 'Could not move that booking: ' + String((e && e.message) || e).slice(0, 160) }, c.headers);
  }
};
