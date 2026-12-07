import { json, requireTeam, buildMessage } from '../../_lib/server.js';

// POST { subject, body, marketing, fields, sample } -> rendered HTML for the preview pane
export async function onRequestPost({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const msg = await buildMessage(env, {
    to: (p.sample && p.sample.email) || 'preview@example.com',
    subject: p.subject || '', body: p.body || '', marketing: !!p.marketing,
    data: { ...(p.fields || {}), ...(p.sample || {}) },
    logoUrl: `${new URL(request.url).origin}/email/logo.png`,
  });
  return json({ subject: msg.subject, html: msg.html });
}
