/* Free-forever ("comp") promo codes.
   A comp salon gets a billing record with status 'comped' in Netlify Blobs
   (s/<slug>/billing). The portal reads that record: no trial banner, no
   "add a card" prompts, and Account > Subscription shows the plan as
   "Free forever (CODE)". The Supabase `promo` table is the source of truth
   for which codes exist. */

import { sbReady, sbSelect, sbWrite } from './_supabase.js';
import { readBilling, writeBilling } from './_stripe.js';

/* {code, label} for a usable comp code, else null. */
export async function lookupCompPromo(raw) {
  const code = String(raw || '').trim().slice(0, 40);
  if (!code || !sbReady()) return null;
  const rows = await sbSelect('promo', `code=ilike.${encodeURIComponent(code)}&limit=1&select=code,kind,label,active,max_redemptions,redeemed`);
  const p = rows && rows[0];
  if (!p || p.active === false || (p.kind || 'comp') !== 'comp') return null;
  const cap = Number(p.max_redemptions || 0);
  if (cap > 0 && Number(p.redeemed || 0) >= cap) return null;
  return { code: p.code, label: p.label || 'Free forever', redeemed: Number(p.redeemed || 0) };
}

export function isComped(billing) {
  return !!(billing && (billing.status === 'comped' || billing.comped === true));
}

/* Mark a salon free-forever. Never downgrades a paying subscription. */
export async function markComped(slug, promo, by) {
  const cur = await readBilling(slug);
  if (cur && ['active', 'trialing', 'past_due'].indexOf(cur.status) !== -1 && cur.subscriptionId) {
    return { ok: false, reason: 'has_subscription' };
  }
  if (isComped(cur)) return { ok: true, already: true, billing: cur };
  const rec = Object.assign({}, cur || {}, {
    status: 'comped', comped: true,
    promo: promo.code, promoLabel: promo.label,
    compedAt: Date.now(), compedBy: by || 'signup'
  });
  await writeBilling(slug, rec);
  /* count the redemption (best-effort; the Apps Script registry also counts) */
  try {
    await sbWrite('promo', 'update', `code=eq.${encodeURIComponent(promo.code)}`, { redeemed: (promo.redeemed || 0) + 1 });
  } catch (e) { /* counting never blocks the comp */ }
  return { ok: true, billing: rec };
}
