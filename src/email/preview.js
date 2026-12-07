import { json, requireTeam, buildMessage } from '../lib/server.js';
import { findPass, passBlock } from '../lib/pass.js';

// POST { subject, body, marketing, fields, sample } -> rendered HTML for the preview pane
export async function onRequestPost({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const origin = new URL(request.url).origin;
  const data = { ...(p.fields || {}), ...(p.sample || {}) };
  if (/\{\{\s*pass_block\s*\}\}/.test(p.body || '')) {
    // Show the real pass for the first recipient, or a sample QR so the layout is visible.
    const pass = p.sample && p.sample.email ? await findPass(env, p.sample.email, { eventId: data.event_id, submissionId: data.submission_id }) : null;
    data.pass_block = passBlock(origin, pass || { token: 'SAMPLE-PASS-PREVIEW', event_name: data.event_name });
  }
  const msg = await buildMessage(env, {
    to: (p.sample && p.sample.email) || 'preview@example.com',
    subject: p.subject || '', body: p.body || '', marketing: !!p.marketing, data, style: p.style === 'personal' ? 'personal' : 'branded',
    logoUrl: `${origin}/email/logo.png`,
  });
  return json({ subject: msg.subject, html: msg.html });
}
