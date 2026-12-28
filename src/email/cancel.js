import { json, requireTeam, emailScope } from '../lib/server.js';

// POST { ids: [email_log ids] } -> cancels scheduled emails that haven't gone out yet.
// Emails are queued in batches; cancelling one cancels its whole batch (the people sent together).
export async function onRequestPost({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const scope = await emailScope(env, me);
  if (!scope) return json({ error: 'You don’t have access to the Email Center.' }, 403);
  const mine = scope === 'sponsors' ? ' AND sent_by = ?' : '';
  const { ids = [] } = await request.json().catch(() => ({}));
  const list = ids.slice(0, 500).map(Number).filter(Boolean);
  if (!list.length) return json({ error: 'Nothing to cancel.' }, 400);
  const r = await env.DB.prepare(`SELECT DISTINCT resend_id FROM email_log WHERE status = 'scheduled'${mine} AND id IN (${list.map(() => '?').join(',')})`).bind(...(mine ? [me.id] : []), ...list).all();
  let cancelled = 0; const failed = [];
  for (const row of r.results || []) {
    const ref = row.resend_id || '';
    if (ref.startsWith('job:')) {
      const job = await env.DB.prepare("UPDATE email_jobs SET status = 'cancelled', payload = '{}' WHERE id = ? AND status = 'pending'").bind(ref.slice(4)).run();
      if (!job.meta.changes) { failed.push(ref); continue; }
    } else {
      const res = await fetch(`https://api.resend.com/emails/${ref}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}` } });
      if (!res.ok) { failed.push(ref); continue; }
    }
    const u = await env.DB.prepare("UPDATE email_log SET status = 'cancelled' WHERE resend_id = ? AND status = 'scheduled'").bind(ref).run();
    cancelled += u.meta.changes || 0;
  }
  return json({ ok: !failed.length, cancelled, failed });
}
