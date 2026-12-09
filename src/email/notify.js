import { json, buildMessage, sendBatch, logResults, clean } from '../lib/server.js';
import { byId, DEFAULT_FIELDS } from '../lib/templates.js';
import { addToList } from '../audience.js';

// Called by the public forms right after someone submits.
// It never trusts the browser's data: it looks the entry up in Supabase, checks it is brand new,
// and sends at most one confirmation per entry, plus an alert to the team inbox.
const KINDS = {
  sponsor:    { table: 'sponsor_inquiries',       template: 'sponsor_received',    label: 'Sponsor inquiry',     tool: 'sponsors.html#admin',
                data: r => ({ name: String(r.contact_name_title || '').split(/[,–-]/)[0], company: r.company_name }) },
  ambassador: { table: 'ambassador_applications', template: 'ambassador_received', label: 'Ambassador application', tool: 'ambassadors.html#admin',
                data: r => ({ name: r.full_name }) },
  vehicle:    { table: 'submissions',             template: 'vehicle_received',    label: 'Vehicle submission',  tool: 'submissions.html#admin',
                data: r => ({ name: r.full_name, vehicle: r.vehicle }) },
  careers:    { table: 'careers_applications',    template: 'careers_received',    label: 'Job application',     tool: 'careers.html#admin',
                data: r => ({ name: r.full_name, role: r._role || 'the open role' }) },
};

async function sbGet(env, path) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  return r.ok ? r.json() : [];
}

export async function onRequestPost({ request, env }) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.RESEND_API_KEY || !env.DB) return json({ ok: false, skipped: 'not configured' });
  const p = await request.json().catch(() => ({}));
  const k = KINDS[p.kind];
  if (!k) return json({ error: 'unknown form' }, 400);

  let rows = [];
  if (p.id && /^[0-9a-f-]{36}$/i.test(p.id)) rows = await sbGet(env, `${k.table}?id=eq.${p.id}&select=*`);
  else if (p.email) rows = await sbGet(env, `${k.table}?email=eq.${encodeURIComponent(clean(p.email))}&select=*&order=submitted_at.desc&limit=1`);
  const rec = rows[0];
  if (!rec || !rec.email) return json({ ok: false });

  const created = new Date(rec.created_at || rec.submitted_at || 0).getTime();
  if (!created || Date.now() - created > 20 * 60_000) return json({ ok: false, skipped: 'old entry' });

  const ref = `${k.table}:${rec.id}`;
  const claim = await env.DB.prepare('INSERT OR IGNORE INTO auto_sent (record_ref) VALUES (?)').bind(ref).run();
  if (!claim.meta.changes) return json({ ok: true, skipped: 'already sent' });

  if (p.kind === 'careers' && rec.job_id) {
    const j = await sbGet(env, `careers_jobs?id=eq.${rec.job_id}&select=title`);
    rec._role = j[0] && j[0].title;
  }
  if (p.kind === 'vehicle' && rec.event_id) {
    const e = await sbGet(env, `events?id=eq.${rec.event_id}&select=name`);
    if (e[0]) rec._event = e[0].name;
  }

  const LIST = { sponsor: 'sponsors', ambassador: 'ambassadors', vehicle: 'vehicles', careers: 'careers' }[p.kind];
  if (LIST) await addToList(env, { email: rec.email, name: rec.full_name || String(rec.contact_name_title || '').split(/[,–-]/)[0].trim(), list: LIST, source: p.kind + ' form' });
  const tpl = byId(k.template);
  const logoUrl = `${new URL(request.url).origin}/email/logo.png`;
  const data = { ...DEFAULT_FIELDS, ...(rec._event ? { event_name: rec._event } : {}), ...k.data(rec) };
  const confirm = await buildMessage(env, { to: clean(rec.email), subject: tpl.subject, body: tpl.body, data, logoUrl });
  const alert = await buildMessage(env, {
    to: clean(env.TEAM_ALERT_TO),
    subject: `New ${k.label}: ${data.company || data.name || rec.email}`,
    body: `## New ${k.label}\n- **Name:** ${data.name || '-'}\n${data.company ? `- **Company:** ${data.company}\n` : ''}${data.vehicle ? `- **Vehicle:** ${data.vehicle}\n` : ''}${data.role ? `- **Role:** ${data.role}\n` : ''}- **Email:** ${rec.email}\n\n[Open in the TORQ Portal](${env.PORTAL_URL}/${k.tool})`,
    logoUrl,
  });
  const results = await sendBatch(env, [confirm, alert]);
  await logResults(env, results.map((x, i) => ({
    sent_by: 'auto', to: x.to, subject: [confirm, alert][i].subject, template: i ? 'team_alert' : k.template,
    category: 'Automatic', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error,
  })));
  return json({ ok: true });
}
