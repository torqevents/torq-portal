import { json, requireTeam, emailScope } from '../lib/server.js';
import { TEMPLATES, DEFAULT_FIELDS } from '../lib/templates.js';

// Templates, default event details, and the TORQ shows from Vehicle Submissions → Events
// so the send window can fill in a show's name, date and venue with one pick.
export async function onRequestGet({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  let shows = [];
  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/events?select=*&order=event_date.desc.nullslast`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` },
    });
    if (r.ok) shows = (await r.json()).map(e => ({ id: e.id, name: e.name, event_date: e.event_date, location: e.location || '', time: e.event_time || e.time || '', active: e.active }));
  } catch {}
  const scope = await emailScope(env, me);
  return json({ scope, templates: scope === 'sponsors' ? TEMPLATES.filter(t => t.group === 'Sponsors') : scope ? TEMPLATES : [], fields: DEFAULT_FIELDS, shows });
}
