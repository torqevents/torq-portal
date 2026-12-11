import { json, requireTeam, buildMessage, sendBatch, logResults, clean, bouncedSet } from '../lib/server.js';
import { byId, DEFAULT_FIELDS } from '../lib/templates.js';
import { findPass, passBlock } from '../lib/pass.js';

// POST /api/email/decision  { kind, id, status, preview? }
// Called by the portal when a team member approves, declines or waitlists someone.
// With preview:true it only builds the email and returns it (subject + html) so the team can
// look it over; the same call without preview sends it (once per record and status).
// Approved vehicles get their check-in QR pass. Sponsors are never emailed about decisions.

const KINDS = {
  vehicle:    { table: 'submissions', src: 'supabase', label: 'vehicle',
                tpl: { approved: 'vehicle_approved', denied: 'vehicle_declined', declined: 'vehicle_declined', waitlist: 'vehicle_waitlisted', waitlisted: 'vehicle_waitlisted' },
                data: r => ({ name: r.full_name, vehicle: r.vehicle }) },
  // Sponsors are never told they were approved or declined, so there is no 'sponsor' kind here.
  ambassador: { table: 'ambassador_applications', src: 'supabase', label: 'ambassador',
                tpl: { approved: 'ambassador_accepted', accepted: 'ambassador_accepted', denied: 'ambassador_declined', declined: 'ambassador_declined' },
                data: r => ({ name: r.full_name }) },
  careers:    { table: 'careers_applications', src: 'supabase', label: 'applicant',
                tpl: { accepted: 'careers_offer', declined: 'careers_declined', interview: 'careers_interview' },
                data: r => ({ name: r.full_name, role: r._role || 'the open role' }) },
  media:      { table: 'media_applications', src: 'd1', label: 'media',
                tpl: { approved: 'media_accepted', declined: 'media_declined', waitlist: 'media_waitlist' },
                data: r => ({ name: r.full_name }) },
};

const ET = { timeZone: 'America/New_York' };
const nowIso = () => new Date().toISOString();

async function sb(env, path) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  return r.ok ? r.json() : [];
}

function fromTix(e) {
  const d = new Date(e.starts_at), t = x => x.toLocaleTimeString('en-US', { ...ET, hour: 'numeric', minute: '2-digit' });
  return {
    event_name: e.name,
    event_date: d.toLocaleDateString('en-US', { ...ET, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    event_time: `${t(d)}${e.ends_at ? ' – ' + t(new Date(e.ends_at)) : ''}`,
    event_venue: [e.venue, e.city].filter(Boolean).join(', ') || DEFAULT_FIELDS.event_venue,
  };
}

// The show this person applied for, or the next upcoming show.
export async function eventFields(env, { id, name } = {}) {
  let e = null;
  if (id) e = await env.DB.prepare('SELECT * FROM tix_events WHERE id = ? OR supa_id = ? OR slug = ?').bind(String(id), String(id), String(id)).first();
  if (!e && name) e = await env.DB.prepare('SELECT * FROM tix_events WHERE name = ? ORDER BY starts_at DESC').bind(String(name)).first();
  if (!e && id && /^[0-9a-f-]{36}$/i.test(id)) {
    const s = (await sb(env, `events?id=eq.${id}&select=*`))[0];
    if (s) {
      const d = s.event_date ? new Date(String(s.event_date).length <= 10 ? s.event_date + 'T12:00:00' : s.event_date) : null;
      return { ...DEFAULT_FIELDS, event_name: s.name, ...(d ? { event_date: d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) } : {}), ...(s.location ? { event_venue: s.location } : {}), ...(s.event_time ? { event_time: s.event_time } : {}) };
    }
  }
  if (!e) e = await env.DB.prepare("SELECT * FROM tix_events WHERE COALESCE(archived,0) = 0 AND status != 'draft' AND starts_at > ? ORDER BY starts_at LIMIT 1").bind(nowIso()).first();
  return e ? { ...DEFAULT_FIELDS, ...fromTix(e) } : { ...DEFAULT_FIELDS };
}

export async function onRequestPost({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const k = KINDS[p.kind];
  const status = String(p.status || '').toLowerCase();
  if (!k || !k.tpl[status]) return json({ ok: true, skipped: 'no email for this status' });
  if (!/^[0-9a-z-]{8,64}$/i.test(String(p.id || ''))) return json({ error: 'Bad id' }, 400);

  const rec = k.src === 'd1'
    ? await env.DB.prepare(`SELECT * FROM ${k.table} WHERE id = ?`).bind(p.id).first()
    : (await sb(env, `${k.table}?id=eq.${p.id}&select=*`))[0];
  if (!rec || !rec.email) return json({ error: 'Could not find that record.' }, 404);
  // Only email what the record actually says (so nobody can trigger a fake approval).
  if (String(rec.status || '').toLowerCase() !== status) return json({ error: 'The status has not saved yet. Try again.' }, 409);

  const to = clean(rec.email);
  const ref = `${k.table}:${rec.id}`;
  if (p.preview) {
    const prior = await env.DB.prepare('SELECT 1 FROM auto_sent WHERE record_ref = ?').bind(`decision:${ref}:${status}`).first();
    const msg = await build(env, request, k, rec, status, to);
    return json({ ok: true, preview: true, to, subject: msg.subject, html: msg.html, already: !!prior });
  }
  const claim = await env.DB.prepare('INSERT OR IGNORE INTO auto_sent (record_ref) VALUES (?)').bind(`decision:${ref}:${status}`).run();
  if (!claim.meta.changes && !p.resend) return json({ ok: true, skipped: 'already emailed', to });
  if ((await bouncedSet(env, [to])).size) return json({ ok: false, skipped: 'bounced', to, error: 'This address bounced before, so no email was sent.' });

  const template = k.tpl[status];
  const msg = await build(env, request, k, rec, status, to);
  const [x] = await sendBatch(env, [msg]);
  await logResults(env, [{ sent_by: me.id, sent_by_email: me.email, to, subject: msg.subject, template, category: 'Automatic', record_ref: ref,
    status: x.queued ? 'scheduled' : x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error, scheduled_at: x.scheduled_at || null }]);
  if (!x.ok) await env.DB.prepare('DELETE FROM auto_sent WHERE record_ref = ?').bind(`decision:${ref}:${status}`).run();
  return json({ ok: !!x.ok, to, template, queued: !!x.queued, error: x.error });
}

async function build(env, request, k, rec, status, to) {
  if (k.table === 'careers_applications' && rec.job_id && !rec._role) {
    const j = await sb(env, `careers_jobs?id=eq.${rec.job_id}&select=title`);
    rec._role = j[0] && j[0].title;
  }
  const origin = new URL(request.url).origin;
  const fields = await eventFields(env, { id: rec.event_id, name: rec.event_name });
  const data = { ...fields, ...k.data(rec) };
  const tpl = byId(k.tpl[status]);
  if (/\{\{\s*pass_block\s*\}\}/.test(tpl.body)) {
    data.pass_block = passBlock(origin, await findPass(env, to, { eventId: rec.event_id, submissionId: rec.id }));
  }
  return buildMessage(env, { to, subject: tpl.subject, body: tpl.body, data, logoUrl: `${origin}/email/logo.png` });
}
