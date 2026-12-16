/* Owner booking settings — see booking-rules.js. */
import { getDataStore } from './_lib.js';

export const RULE_DEFAULTS = { noticeHours: 0, confirmNote: '', ownerAlerts: true };
export function rulesKey(slug) { return `s/${slug}/booking-rules`; }
export async function readRules(slug) {
  try {
    const r = await getDataStore().get(rulesKey(slug), { type: 'json' });
    return Object.assign({}, RULE_DEFAULTS, r || {});
  } catch (e) { return Object.assign({}, RULE_DEFAULTS); }
}

