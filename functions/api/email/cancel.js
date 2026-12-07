import { json, requireTeam } from '../../_lib/server.js';

// POST { ids: [email_log ids] } -> cancels scheduled emails that haven't gone out yet
export async function onRequestPost({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const { ids = [] } = await request.json().catch(() => ({}));
  const list = ids.slice(0, 40).map(Number).filter(Boolean);
  if (!list.length) return json({ error: 'Nothing to cancel.' }, 400);
  const r = await env.DB.prepare(`SELECT id, resend_id FROM email_log WHERE status = 'scheduled' AND id IN (${list.map(() => '?').join(',')})`).bind(...list).all();
  let cancelled = 0; const failed = [];
  for (const row of r.results || []) {
    const res = await fetch(`https://api.resend.com/emails/${row.resend_id}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}` } });
    if (res.ok) { cancelled++; await env.DB.prepare("UPDATE email_log SET status = 'cancelled' WHERE id = ?").bind(row.id).run(); }
    else failed.push(row.id);
  }
  return json({ ok: !failed.length, cancelled, failed });
}
