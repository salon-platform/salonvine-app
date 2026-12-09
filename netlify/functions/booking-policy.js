/* What a booking will cost to hold, BEFORE the client confirms.

   Public — the booking page calls this when the client reaches "Your details",
   once the services, time and stylist are known, and shows the answer next to
   the Confirm button. No surprises: the deposit, the free-cancellation
   deadline and the no-show fee are on screen before anything is booked.

   POST {slug, serviceIds:[...], stylistId, startsAt}
     -> {ok, policy:{depositCents, feeCents, windowHours, card:'off'|'optional'|'required',
                     lines:[...plain sentences...]}}                             */

import { cors, json, parseBody, normSlug, getSalonRegistry } from './_lib.js';
import { sbReady, sbSalon } from './_supabase.js';
import { computePolicy, policyLines } from './_noshow.js';

const NONE = { depositCents: 0, feeCents: 0, windowHours: 24, card: 'off', lines: [] };

export default async (req) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);
  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);
  const slug = normSlug(body.slug);
  if (!slug) return json(400, { error: 'Missing salon.' }, c.headers);

  try {
    const registry = await getSalonRegistry(slug);
    if (!registry || !sbReady()) return json(200, { ok: true, policy: NONE }, c.headers);
    const salon = await sbSalon(slug);
    if (!salon) return json(200, { ok: true, policy: NONE }, c.headers);
    const pol = await computePolicy({
      slug, registry, salon,
      serviceIds: Array.isArray(body.serviceIds) ? body.serviceIds : [],
      stylistId: body.stylistId ? String(body.stylistId) : null
    });
    if (!pol.active) return json(200, { ok: true, policy: { ...NONE, windowHours: pol.windowHours } }, c.headers);
    const startsAt = typeof body.startsAt === 'string' ? body.startsAt.slice(0, 40) : '';
    return json(200, {
      ok: true,
      policy: {
        depositCents: pol.depositCents, feeCents: pol.feeCents,
        windowHours: pol.windowHours, card: pol.card,
        lines: policyLines(pol, { startsAt, tz: salon.timezone })
      }
    }, c.headers);
  } catch (e) {
    /* a hiccup here means the page shows no policy box and the deposit step
       decides again after booking — never a blocked booking */
    return json(200, { ok: true, policy: NONE }, c.headers);
  }
};
