// Media pass applications (photographers, videographers, creators, press).
// Stored in Cloudflare D1. Public: POST /api/media/apply. Team: list + approve/decline.
import { json, requireTeam, hasPerm, buildMessage, sendBatch, logResults, EMAIL_RE, clean } from './lib/server.js';
import { byId, DEFAULT_FIELDS } from './lib/templates.js';
import { addToList } from './audience.js';

const s = (v, n = 500) => String(v ?? '').trim().slice(0, n);

export async function apply({ request, env }) {
  const p = await request.json().catch(() => ({}));
  if (p.website) return json({ ok: true }); // bots fill the hidden field
  const row = {
    full_name: s(p.full_name, 120), email: clean(p.email), phone: s(p.phone, 40), outlet: s(p.outlet, 160), role: s(p.role, 60),
    team_size: Math.max(1, Math.min(10, parseInt(p.team_size) || 1)), team_names: s(p.team_names, 400), instagram: s(p.instagram, 120),
    portfolio: s(p.portfolio, 400), event_id: s(p.event_id, 80), event_name: s(p.event_name, 160), coverage: s(p.coverage, 300),
    equipment: s(p.equipment, 400), notes: s(p.notes, 1500), agree: p.agree ? 1 : 0,
  };
  if (!row.full_name || !EMAIL_RE.test(row.email) || !row.portfolio || !row.agree) return json({ error: 'Please fill in your name, email, portfolio and accept the media guidelines.' }, 400);
  const dup = await env.DB.prepare("SELECT id FROM media_applications WHERE email = ? AND COALESCE(event_id,'') = ? AND created_at > ?").bind(row.email, row.event_id, new Date(Date.now() - 864e5).toISOString()).first();
  if (dup) return json({ ok: true, id: dup.id, duplicate: true });
  const id = crypto.randomUUID();
  const cols = Object.keys(row);
  await env.DB.prepare(`INSERT INTO media_applications (id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`).bind(id, ...cols.map(k => row[k])).run();

  await addToList(env, { email: row.email, name: row.full_name, list: 'media', source: 'media form' });
  // Thank-you to the applicant + alert to the team.
  if (env.RESEND_API_KEY) {
    try {
      const origin = new URL(request.url).origin, logoUrl = `${origin}/email/logo.png`, tpl = byId('media_received');
      const data = { ...DEFAULT_FIELDS, ...(row.event_name ? { event_name: row.event_name } : {}), name: row.full_name };
      const msgs = [
        await buildMessage(env, { to: row.email, subject: tpl.subject, body: tpl.body, data, logoUrl }),
        await buildMessage(env, { to: clean(env.TEAM_ALERT_TO), subject: `New media pass request: ${row.full_name}${row.outlet ? ' (' + row.outlet + ')' : ''}`, logoUrl,
          body: `## New Media Pass Request\n- **Name:** ${row.full_name}\n- **Outlet / brand:** ${row.outlet || '-'}\n- **Role:** ${row.role || '-'}\n- **Team size:** ${row.team_size}\n- **Show:** ${row.event_name || '-'}\n- **Instagram:** ${row.instagram || '-'}\n- **Portfolio:** ${row.portfolio}\n- **Email:** ${row.email}\n\n[Review in the TORQ Portal](${env.PORTAL_URL}/media#admin)` }),
      ];
      const res = await sendBatch(env, msgs);
      await logResults(env, res.map((x, i) => ({ sent_by: 'auto', to: x.to, subject: msgs[i].subject, template: i ? 'team_alert' : 'media_received', category: 'Automatic', record_ref: `media:${id}`, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error })));
    } catch {}
  }
  return json({ ok: true, id });
}

export async function list({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (!(await hasPerm(env, me, 'media.view'))) return json({ error: 'You don’t have access to Media Passes. Ask Wali to switch on “See media pass requests” for you.' }, 403);
  const r = await env.DB.prepare('SELECT * FROM media_applications ORDER BY created_at DESC LIMIT 2000').all();
  return json({ rows: r.results || [] });
}

export async function status({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (!(await hasPerm(env, me, 'media.review'))) return json({ error: 'You don’t have access to approve media passes.' }, 403);
  const p = await request.json().catch(() => ({}));
  if (!['pending', 'approved', 'declined', 'waitlist'].includes(p.status)) return json({ error: 'Unknown status' }, 400);
  await env.DB.prepare('UPDATE media_applications SET status=?, reviewed_by=?, reviewed_at=?, internal_note=COALESCE(?, internal_note) WHERE id=?')
    .bind(p.status, me.name, new Date().toISOString(), p.note ?? null, p.id).run();
  return json({ ok: true });
}
