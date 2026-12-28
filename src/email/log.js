import { json, requireTeam, emailScope } from '../lib/server.js';

// GET /api/email/log?q=&template=&record=&limit=
export async function onRequestGet({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const scope = await emailScope(env, me);
  if (!scope) return json({ error: 'You don’t have access to the Email Center.' }, 403);
  if (!env.DB) return json({ rows: [] });
  const u = new URL(request.url);
  const where = [], args = [];
  if (scope === 'sponsors') { where.push('sent_by = ?'); args.push(me.id); } // they only see what they sent
  const q = (u.searchParams.get('q') || '').trim().toLowerCase();
  if (q) { where.push('(to_email LIKE ? OR subject LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (u.searchParams.get('template')) { where.push('template = ?'); args.push(u.searchParams.get('template')); }
  if (u.searchParams.get('record')) { where.push('record_ref = ?'); args.push(u.searchParams.get('record')); }
  if (u.searchParams.get('status')) { where.push('status = ?'); args.push(u.searchParams.get('status')); }
  const limit = Math.min(500, Number(u.searchParams.get('limit')) || 200);
  const r = await env.DB.prepare(`SELECT * FROM email_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`).bind(...args).all();
  const s = scope === 'sponsors' ? await env.DB.prepare("SELECT status, COUNT(*) n FROM email_log WHERE sent_by = ? GROUP BY status").bind(me.id).all() : await env.DB.prepare("SELECT status, COUNT(*) n FROM email_log GROUP BY status").all();
  return json({ rows: r.results || [], totals: Object.fromEntries((s.results || []).map(x => [x.status, x.n])) });
}
