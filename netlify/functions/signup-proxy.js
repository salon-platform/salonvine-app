/* New-salon signup. Called from salonvine.com (CORS-allowed).
   1. Forwards the signup to the Apps Script registry (type:'signupSite') with
      SV_SIGNUP_TOKEN added server-side — the token never ships to a browser.
      This keeps the founder console, promo/comp logic, and slug generation
      exactly as they are.
   2. Creates the SAME salon in Supabase (salon + owner stylist + service menu
      + offers) under the slug the registry returned, so the new site renders on
      the live engine (SEO, bookings) and the owner portal reads real data — the
      new home for every salon. Best-effort: never blocks the signup, and
      sb-migrate can backfill if it fails.
   3. Creates the owner's portal account (inactive, invite-coded) under
      s/<slug>/users/ and relays a set-password invite email (+ text).
   4. Pings the founders. Returns {ok, slug, url}. */

import {
  cors, json, parseBody, normSlug, normEmail,
  getDataStore, userKey, newCode, welcomeLink, relayMail
} from './_lib.js';
import { lookupCompPromo, markComped } from './_promo.js';
import { sbReady, sbSalon, sbSelect, sbWrite, sbRpc } from './_supabase.js';
import { parseHoursText, toSalonHoursRows } from './_hours.js';

const REGISTRY_TIMEOUT_MS = 12000;   // Apps Script gets 12s; the function itself has ~26s
const RESEND_INVITE_AFTER_MS = 10 * 60 * 1000;

const PLANS = ['studio', 'pro', 'elite'];

function priceCentsOf(v) {
  const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
  return isFinite(n) ? Math.round(n * 100) : null;
}
function stylistSlug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'stylist';
}

/* Insert a row, but survive schema drift: if PostgREST reports a column the
   table doesn't have, drop that column and try again. `keep` names the columns
   that must never be stripped (a failure on one of those is a real error). */
async function sbInsertResilient(table, row, keep) {
  const must = new Set(keep || []);
  let attempt = Object.assign({}, row);
  for (let i = 0; i < 16; i++) {
    try {
      const ins = await sbWrite(table, 'insert', '', attempt);
      return Array.isArray(ins) ? ins[0] : ins;
    } catch (e) {
      const m = String((e && e.message) || '');
      const mm = m.match(/Could not find the '([^']+)' column|column "([^"]+)"|'([^']+)' column/i);
      const col = mm && (mm[1] || mm[2] || mm[3]);
      if (col && Object.prototype.hasOwnProperty.call(attempt, col) && !must.has(col)) {
        delete attempt[col];
        continue;
      }
      throw e;
    }
  }
  throw new Error('too many unknown columns for ' + table);
}

/* Bring the freshly-signed-up salon onto Supabase so it renders on the live
   engine and the owner portal has real data. Idempotent by slug; best-effort. */
async function createSalonInSupabase({ slug, salon, name, email, phone, plan, theme, accent, tagline, address, services, hours, staff }) {
  if (!sbReady()) return { ok: false, note: 'supabase not configured' };
  const existing = await sbSalon(slug);
  if (existing) return { ok: true, salonId: existing.id, note: 'already in supabase' };

  /* 1) salon row — resilient so a wrong optional column can never fail signup */
  const salonRow = await sbInsertResilient('salon', {
    slug,
    name: salon,
    owner_name: name || '',
    owner_email: email || '',
    email: email || '',
    phone: phone || '',
    plan: plan || 'studio',
    status: 'live',
    theme: theme || 'classic-cream',
    accent_color: accent || '',
    tagline: tagline || '',
    address: (address || '').slice(0, 200),
    timezone: 'America/Detroit'
  }, ['slug', 'name']);
  const salonId = salonRow && salonRow.id;
  if (!salonId) return { ok: false, note: 'salon insert returned no id' };

  /* 2) team — the provided staff list, or the owner alone. Every stylist is a
     public, instant-booking member so the Book button works on day one. */
  const wanted = (Array.isArray(staff) && staff.length)
    ? staff.map((m, i) => ({
        name: String((m && m.name) || m || '').trim().slice(0, 80),
        role: (m && m.role) || (i === 0 ? 'Owner' : 'Barber'),
        bio: String((m && m.bio) || '').slice(0, 600),
        specialty: String((m && m.specialty) || '').slice(0, 120),
        photo_url: String((m && (m.photo_url || m.photo)) || '').slice(0, 500),
        instagram: String((m && m.instagram) || '').replace(/^@+/, '').slice(0, 80)
      })).filter(m => m.name)
    : [{ name: (name || salon || 'Owner').slice(0, 80), role: 'Owner', bio: '', specialty: '', photo_url: '', instagram: '' }];
  const stylistIds = [];
  for (const w of wanted) {
    try {
      const row = {
        salon_id: salonId, name: w.name, slug: stylistSlug(w.name), role: w.role,
        is_active: true, is_public: true, booking_mode: 'instant'
      };
      if (w.bio) row.bio = w.bio;
      if (w.specialty) row.specialty = w.specialty;
      if (w.photo_url) row.photo_url = w.photo_url;
      if (w.instagram) row.instagram = w.instagram;
      const st = await sbInsertResilient('stylist', row, ['salon_id', 'name']);
      if (st && st.id) stylistIds.push(st.id);
    } catch (e) { /* non-fatal */ }
  }

  /* 2b) opening hours (structured rows only) → salon_hours + each stylist's
     working_hours so real availability shows and JSON-LD carries hours. */
  /* Structured rows from a seed/demo caller, or the wizard's free text
     ("Tue–Sat 9–6") parsed into rows. No hours at all = every day closed,
     which the portal's hours editor fixes; the owner is told on Today. */
  const hoursRows = Array.isArray(hours) ? hours : parseHoursText(hours);
  for (const h of hoursRows) {
    const weekday = Number(h && h.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) continue;
    const closed = !!(h.closed || h.is_closed) || !h.opens || !h.closes;
    try {
      await sbInsertResilient('salon_hours', toSalonHoursRows(salonId, [{ weekday, closed, opens: h.opens, closes: h.closes }])[0], ['salon_id', 'weekday']);
    } catch (e) { /* non-fatal */ }
    if (!closed) {
      for (const sid of stylistIds) {
        try {
          await sbInsertResilient('working_hours', {
            stylist_id: sid, weekday, starts_at: String(h.opens), ends_at: String(h.closes)
          }, ['stylist_id', 'weekday']);
        } catch (e) { /* non-fatal */ }
      }
    }
  }

  /* 3) service menu chosen at signup */
  const menu = Array.isArray(services) ? services.filter(s => s && String(s.name || '').trim()) : [];
  const madeServices = [];
  let svcErr = null;
  let order = 0;
  for (const s of menu) {
    order += 1;
    try {
      const mins = parseInt(String(s.minutes || s.duration || '').replace(/[^\d]/g, ''), 10);
      const row = {
        salon_id: salonId, name: String(s.name).trim().slice(0, 80),
        duration_minutes: (Number.isFinite(mins) && mins > 0) ? mins : 30,
        sort_order: order, is_active: true
      };
      const cents = priceCentsOf(s.price);
      if (cents !== null) row.price_cents = cents;
      if (s.category) row.category = String(s.category).trim().slice(0, 60);
      const ins = await sbInsertResilient('service', row, ['salon_id', 'name']);
      if (ins && ins.id) madeServices.push(ins);
    } catch (e) { if (!svcErr) svcErr = String((e && e.message) || e).slice(0, 160); }
  }

  /* 4) every stylist offers every service so bookings can be taken immediately */
  for (const sid of stylistIds) {
    for (const sv of madeServices) {
      try {
        await sbRpc('sv_set_duration', {
          p_stylist_id: sid, p_service_id: sv.id,
          p_minutes: sv.duration_minutes || 30, p_price_cents: sv.price_cents ?? null
        });
      } catch (e) { /* offer is best-effort */ }
    }
  }

  return { ok: true, salonId, stylists: stylistIds.length, services: madeServices.length, hours: hoursRows.filter(h => h && !(h.closed || h.is_closed) && h.opens).length, svcErr };
}

export default async (req, context) => {
  const c = cors(req);
  if (c.preflight) return c.preflight;
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, c.headers);

  const body = await parseBody(req);
  if (!body) return json(400, { error: 'Invalid JSON' }, c.headers);

  const salon = String(body.salon || '').trim().slice(0, 120);
  const name = String(body.name || '').trim().slice(0, 80);
  const email = normEmail(body.email);
  const phone = String(body.phone || '').replace(/[^\d+() .-]/g, '').slice(0, 20);
  const website = String(body.website || '').trim().slice(0, 200);
  const plan = PLANS.indexOf(String(body.plan || '').toLowerCase()) !== -1
    ? String(body.plan).toLowerCase() : 'studio';

  if (!salon || !email) return json(400, { error: 'Salon name and email are required.' }, c.headers);

  const exec = process.env.SV_EXEC;
  const signupToken = process.env.SV_SIGNUP_TOKEN;

  try {
    /* 1) the site address. The wizard suggests one; make sure it is free. */
    let slug = normSlug(body.slug) || normSlug(String(salon).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)) || ('salon-' + Date.now().toString(36));
    if (sbReady()) {
      const base = slug;
      for (let n = 2; n < 50; n++) {
        const taken = await sbSalon(slug);
        /* the same owner retrying the same salon keeps her slug */
        if (!taken || normEmail(taken.owner_email) === email) break;
        slug = `${base}-${n}`;
      }
    }
    const siteUrl = `https://salonvine.com/s/${slug}`;

    /* 2) the live engine first — this is what makes the site exist */
    let sbResult = null;
    try {
      sbResult = await createSalonInSupabase({
        slug, salon, name, email, phone, plan,
        theme: String(body.theme || '').slice(0, 60),
        accent: String(body.accent || '').slice(0, 20),
        tagline: String(body.tagline || '').slice(0, 200),
        address: String(body.address || '').slice(0, 200),
        services: body.services,
        hours: Array.isArray(body.hours) ? body.hours : String(body.hours || '').slice(0, 200),
        staff: Array.isArray(body.staff) ? body.staff : undefined
      });
    } catch (e) {
      sbResult = { ok: false, note: String((e && e.message) || e).slice(0, 300) };
    }
    if (!sbResult || !sbResult.ok) {
      /* no Supabase salon = no website. Say so instead of half-succeeding. */
      console.error('signup-proxy: supabase create failed', slug, sbResult && sbResult.note);
      return json(502, { error: 'Could not create your site right now. Try again in a minute — nothing was charged.', code: String((sbResult && sbResult.note) || '').slice(0, 300) }, c.headers);
    }

    /* 3) the registry (founder console, promo bookkeeping) — with a clock on it */
    let reg = null, regNote = '';
    if (exec && signupToken) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), REGISTRY_TIMEOUT_MS);
      try {
        const res = await fetch(exec, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            token: signupToken, type: 'signupSite',
            salon, name, email, phone, website, plan,
            slug,
            theme: String(body.theme || '').slice(0, 60),
            accent: String(body.accent || '').slice(0, 20),
            tagline: String(body.tagline || '').slice(0, 200),
            services: body.services, hours: (Array.isArray(body.hours) ? '' : body.hours), instagram: body.instagram,
            promo: String(body.promo || '').slice(0, 40)
          }),
          redirect: 'follow',
          signal: ctl.signal
        });
        reg = await res.json().catch(() => null);
        if (!reg || !reg.ok) regNote = (reg && reg.error) || ('registry replied ' + res.status);
      } catch (e) {
        regNote = e && e.name === 'AbortError' ? `registry timed out after ${REGISTRY_TIMEOUT_MS / 1000}s` : String((e && e.message) || e).slice(0, 120);
      } finally { clearTimeout(timer); }
    } else {
      regNote = 'registry not configured (SV_EXEC / SV_SIGNUP_TOKEN)';
    }
    if (!reg || !reg.ok) reg = { ok: true, slug, url: siteUrl, comped: false, promo: '' };
    if (!reg.url) reg.url = siteUrl;

    /* Free-forever promo: record it where the portal looks (billing blob),
       so the owner is never asked for a card. Supabase decides validity. */
    try {
      const promo = body.promo ? await lookupCompPromo(body.promo) : null;
      if (promo || reg.comped) {
        await markComped(slug, promo || { code: String(reg.promo || body.promo || '').toUpperCase(), label: 'Free forever' }, 'signup');
        reg.comped = true; reg.promo = (promo && promo.code) || reg.promo || '';
      }
    } catch (e) { console.error('signup-proxy: comp record failed', slug, e && e.message); }

    /* 2) owner portal account (inactive until she sets a password) */
    const store = getDataStore();
    const existing = await store.get(userKey(slug, email), { type: 'json' });

    let inviteCode;
    if (existing && existing.active) {
      inviteCode = null; // already set up — nothing to invite
    } else if (existing && existing.inviteCode) {
      /* a retry reuses the pending invite — but a second call within minutes
         (double submit, mirrored pipeline) must not send the email twice */
      const fresh = existing.createdAt && (Date.now() - Number(existing.createdAt)) < RESEND_INVITE_AFTER_MS;
      inviteCode = fresh ? null : existing.inviteCode;
    } else {
      inviteCode = newCode(6);
      await store.setJSON(userKey(slug, email), {
        email, name: name || salon, phone, role: 'admin',
        active: false, inviteCode, createdAt: Date.now()
      });
    }

    /* 3) invite email + text */
    if (inviteCode) {
      const link = welcomeLink(slug, inviteCode, email);
      await relayMail({
        to: email,
        subject: `${salon} is live — set up your Salon Vine portal`,
        text: `Hi ${name || 'there'},\n\nYour site is live: ${reg.url}\n\nNext, set the password for your owner portal — that's where bookings land and where you add your stylists:\n${link}\n\nTap the link, choose a password, and you're in. From the portal you can invite your team; each stylist gets her own login. Add the portal to your phone's home screen and it works like an app.\n\n— Salon Vine`
      });
      if (phone) {
        await relayMail({
          sms: { phone },
          text: `Salon Vine: ${salon} is live! Set your portal password here: ${link}`
        });
      }
    }

    /* founder heads-up (best-effort, never blocks the signup) */
    const founders = String(process.env.FOUNDER_ALERT_EMAILS || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    await Promise.all(founders.map(f => relayMail({
      to: f,
      subject: `New Salon Vine signup: ${salon} (${plan})`,
      text: `Salon:  ${salon}\nOwner:  ${name || '—'}\nEmail:  ${email}\nPhone:  ${phone || '—'}\nPlan:   ${plan}\nSite:   ${reg.url}\nPortal: https://salonvine-app.netlify.app/p/${slug}\nSupabase: ${sbResult && sbResult.ok ? ('created (' + (sbResult.services || 0) + ' services' + (sbResult.svcErr ? '; svcErr: ' + sbResult.svcErr : '') + ')') : ('NOT created — ' + ((sbResult && sbResult.note) || 'unknown') + ' — run /api/sb-migrate?slug=' + slug)}`
    }).catch(() => null)));

    return json(200, { ok: true, slug, url: reg.url || siteUrl, comped: !!reg.comped, promo: reg.promo || '', hoursSet: (sbResult.hours || 0) > 0 }, c.headers);
  } catch (e) {
    return json(500, { error: 'Something went wrong. Try again in a minute.' }, c.headers);
  }
};
