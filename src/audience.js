// Subscribers, campaigns and campaign images (all in Cloudflare D1).
import { json, requireTeam, EMAIL_RE, clean } from './lib/server.js';

const tagsOf = t => [...new Set(String(t || '').split(/[,;|]/).map(x => x.trim().toLowerCase()).filter(Boolean))].join(',');

// Separate lists: customers are the people we market shows to; every other group has its own list.
export const LISTS = { customers: 'Customers', vehicles: 'Vehicle owners', media: 'Media', ambassadors: 'Brand ambassadors', sponsors: 'Sponsors & brands', careers: 'Job applicants' };
const listOf = v => (LISTS[v] ? v : 'customers');
const UPSERT = `INSERT INTO subscribers (email, list, name, tags, source) VALUES (?,?,?,?,?)
  ON CONFLICT(email, list) DO UPDATE SET name = COALESCE(NULLIF(excluded.name,''), subscribers.name),
  tags = trim(subscribers.tags || CASE WHEN subscribers.tags != '' AND excluded.tags != '' AND instr(',' || subscribers.tags || ',', ',' || excluded.tags || ',') = 0 THEN ',' || excluded.tags ELSE '' END, ',')`;

// Used by forms and checkout to drop people onto the right list automatically.
export async function addToList(env, { email, name = '', list = 'customers', tags = '', source = '' }) {
  email = clean(email);
  if (!env.DB || !EMAIL_RE.test(email)) return;
  await env.DB.prepare(UPSERT).bind(email, listOf(list), String(name || '').slice(0, 120), tagsOf(tags), String(source || list).slice(0, 60)).run().catch(() => {});
}

// Public sign-up (website footer, Linktree, QR at shows) always joins the customer list.
export async function subscribe({ request, env }) {
  const p = await request.json().catch(() => ({}));
  if (p.website) return json({ ok: true });
  const email = clean(p.email);
  if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
  await env.DB.batch([
    env.DB.prepare(UPSERT).bind(email, 'customers', String(p.name || '').trim().slice(0, 120), tagsOf(p.tags), String(p.source || 'signup').slice(0, 60)),
    env.DB.prepare('DELETE FROM suppressions WHERE email = ? AND reason = ?').bind(email, 'unsubscribed'),
  ]);
  return json({ ok: true });
}

export async function listSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const r = await env.DB.prepare(`SELECT s.*, CASE WHEN x.email IS NULL THEN 'subscribed' WHEN x.reason = 'unsubscribed' THEN 'unsubscribed' ELSE 'bounced' END AS status
    FROM subscribers s LEFT JOIN suppressions x ON x.email = s.email ORDER BY s.created_at DESC LIMIT 50000`).all();
  return json({ rows: r.results || [], lists: LISTS });
}

export async function importSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const extra = tagsOf(p.tags), source = String(p.source || 'import').slice(0, 60), list = listOf(p.list);
  const rows = (Array.isArray(p.rows) ? p.rows : []).map(r => ({ email: clean(r.email), name: String(r.name || '').trim().slice(0, 120), tags: tagsOf([r.tags, extra].filter(Boolean).join(',')) })).filter(r => EMAIL_RE.test(r.email)).slice(0, 5000);
  const stmt = env.DB.prepare(UPSERT);
  for (let i = 0; i < rows.length; i += 90) await env.DB.batch(rows.slice(i, i + 90).map(r => stmt.bind(r.email, list, r.name, r.tags, source)));
  return json({ ok: true, imported: rows.length });
}

export async function removeSubs({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const { emails = [], list } = await request.json().catch(() => ({}));
  const L = listOf(list);
  const xs = emails.map(clean).filter(Boolean).slice(0, 2000);
  for (let i = 0; i < xs.length; i += 90) await env.DB.batch(xs.slice(i, i + 90).map(e => env.DB.prepare('DELETE FROM subscribers WHERE email = ? AND list = ?').bind(e, L)));
  return json({ ok: true, removed: xs.length });
}

// Fills every list from what's already in the system: ticket buyers who opted in, car owners,
// media, ambassadors, sponsors and job applicants. Safe to run again; it only adds people.
export async function syncLists({ request, env }) {
  if (!(await requireTeam(request, env))) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const sb = async path => { try { const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } }); return r.ok ? r.json() : []; } catch { return []; } };
  const rows = [];
  const push = (list, email, name, tags, source) => { email = clean(email); if (EMAIL_RE.test(email)) rows.push([email, list, String(name || '').slice(0, 120), tagsOf(tags), source]); };
  ((await env.DB.prepare("SELECT email, name FROM tix_orders WHERE status = 'paid' AND marketing = 1 AND demo = 0").all()).results || []).forEach(r => push('customers', r.email, r.name, 'ticket buyer', 'tickets'));
  ((await env.DB.prepare('SELECT email, full_name, status FROM media_applications').all()).results || []).forEach(r => push('media', r.email, r.full_name, r.status, 'media form'));
  (await sb('submissions?select=email,full_name,status&limit=10000')).forEach(r => push('vehicles', r.email, r.full_name, r.status, 'vehicle form'));
  (await sb('ambassador_applications?select=email,full_name,status&limit=10000')).forEach(r => push('ambassadors', r.email, r.full_name, r.status, 'ambassador form'));
  (await sb('sponsor_inquiries?select=email,company_name,contact_name_title,status&limit=10000')).forEach(r => push('sponsors', r.email, String(r.contact_name_title || '').split(/[,–-]/)[0].trim() || r.company_name, r.status, 'sponsor form'));
  (await sb('careers_applications?select=email,full_name,status&limit=10000')).forEach(r => push('careers', r.email, r.full_name, r.status, 'careers form'));
  const stmt = env.DB.prepare(`INSERT INTO subscribers (email, list, name, tags, source) VALUES (?,?,?,?,?) ON CONFLICT(email, list) DO NOTHING`);
  let added = 0;
  for (let i = 0; i < rows.length; i += 90) { const res = await env.DB.batch(rows.slice(i, i + 90).map(r => stmt.bind(...r))); added += res.reduce((a, x) => a + (x.meta.changes || 0), 0); }
  return json({ ok: true, checked: rows.length, added });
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
