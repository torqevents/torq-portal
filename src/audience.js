// Subscribers, campaigns and campaign images (all in Cloudflare D1).
import { json, requireTeam, EMAIL_RE, clean } from './lib/server.js';

const tagsOf = t => [...new Set(String(t || '').split(/[,;|]/).map(x => x.trim().toLowerCase()).filter(Boolean))].join(',');

// Public sign-up (website footer, Linktree, QR at shows). Re-subscribing clears an old unsubscribe.
export async function subscribe({ request, env }) {
  const p = await request.json().catch(() => ({}));
  if (p.website) return json({ ok: true });
  const email = clean(p.email);
  if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
  const name = String(p.name || '').trim().slice(0, 120), source = String(p.source || 'signup').slice(0, 60);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO subscribers (email, name, tags, source) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET name = COALESCE(NULLIF(excluded.name,''), subscribers.name)").bind(email, name, tagsOf(p.tags), source),
    env.DB.prepare('DELETE FROM suppressions WHERE email = ?').bind(email),
  ]);
  return json({ ok: true });
}

export async function listSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const r = await env.DB.prepare("SELECT s.*, CASE WHEN x.email IS NULL THEN 'subscribed' ELSE 'unsubscribed' END AS status FROM subscribers s LEFT JOIN suppressions x ON x.email = s.email ORDER BY s.created_at DESC LIMIT 20000").all();
  return json({ rows: r.results || [] });
}

export async function importSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const extra = tagsOf(p.tags), source = String(p.source || 'import').slice(0, 60);
  const rows = (Array.isArray(p.rows) ? p.rows : []).map(r => ({ email: clean(r.email), name: String(r.name || '').trim().slice(0, 120), tags: tagsOf([r.tags, extra].filter(Boolean).join(',')) })).filter(r => EMAIL_RE.test(r.email)).slice(0, 5000);
  const stmt = env.DB.prepare(`INSERT INTO subscribers (email, name, tags, source) VALUES (?,?,?,?)
    ON CONFLICT(email) DO UPDATE SET name = COALESCE(NULLIF(excluded.name,''), subscribers.name),
    tags = trim(subscribers.tags || CASE WHEN subscribers.tags != '' AND excluded.tags != '' THEN ',' ELSE '' END || excluded.tags, ',')`);
  for (let i = 0; i < rows.length; i += 90) await env.DB.batch(rows.slice(i, i + 90).map(r => stmt.bind(r.email, r.name, r.tags, source)));
  return json({ ok: true, imported: rows.length });
}

export async function removeSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const { emails = [] } = await request.json().catch(() => ({}));
  const list = emails.map(clean).filter(Boolean).slice(0, 2000);
  for (let i = 0; i < list.length; i += 90) await env.DB.batch(list.slice(i, i + 90).map(e => env.DB.prepare('DELETE FROM subscribers WHERE email = ?').bind(e)));
  return json({ ok: true, removed: list.length });
}

// Campaigns: one row per send; delivery numbers come from the email log.
export async function listCampaigns({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const r = await env.DB.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM email_log l WHERE l.record_ref = 'campaign:' || c.id AND l.status = 'sent') AS sent_count,
      (SELECT COUNT(*) FROM email_log l WHERE l.record_ref = 'campaign:' || c.id AND l.status = 'scheduled') AS scheduled_count,
      (SELECT COUNT(*) FROM email_log l WHERE l.record_ref = 'campaign:' || c.id AND l.status = 'failed') AS failed_count
    FROM campaigns c ORDER BY c.created_at DESC LIMIT 200`).all();
  return json({ rows: r.results || [] });
}
export async function createCampaign({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO campaigns (id, name, subject, audience, recipients, scheduled_at, sent_by) VALUES (?,?,?,?,?,?,?)')
    .bind(id, String(p.name || p.subject || 'Campaign').slice(0, 160), String(p.subject || '').slice(0, 300), String(p.audience || '').slice(0, 160), Number(p.recipients) || 0, p.scheduled_at || null, me.email).run();
  return json({ ok: true, id });
}

// Images for campaigns (product shots, flyers). Stored in D1, served from /api/img/<id>.
export async function uploadImage({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const type = request.headers.get('content-type') || '';
  if (!/^image\/(jpeg|png|gif|webp)$/.test(type)) return json({ error: 'Upload a JPG, PNG, GIF or WebP image.' }, 400);
  const buf = await request.arrayBuffer();
  if (buf.byteLength > 1_800_000) return json({ error: 'That image is too big. Keep it under 1.8 MB.' }, 400);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  await env.DB.prepare('INSERT INTO email_images (id, mime, data, name, uploaded_by) VALUES (?,?,?,?,?)').bind(id, type, buf, request.headers.get('x-file-name') || '', me.email).run();
  return json({ ok: true, url: `${new URL(request.url).origin}/api/img/${id}` });
}
export async function serveImage({ env, params }) {
  const row = await env.DB.prepare('SELECT mime, data FROM email_images WHERE id = ?').bind(params.id).first();
  if (!row) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(row.data), { headers: { 'content-type': row.mime, 'cache-control': 'public, max-age=31536000, immutable' } });
}
