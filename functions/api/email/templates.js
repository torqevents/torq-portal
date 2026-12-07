import { json, requireTeam } from '../../_lib/server.js';
import { TEMPLATES, DEFAULT_FIELDS } from '../../_lib/templates.js';

export async function onRequestGet({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  return json({ templates: TEMPLATES, fields: DEFAULT_FIELDS });
}
