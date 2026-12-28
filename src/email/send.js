import { json, requireTeam, emailScope, EMAIL_RE, clean, suppressedSet, bouncedSet, undeliverable, buildMessage, sendBatch, logResults } from '../lib/server.js';
import { byId } from '../lib/templates.js';
import { findPass, passBlock } from '../lib/pass.js';

// POST /api/email/send
// { recipients: [{ email, name?, ...fields }], subject, body, template?, marketing?, fields?, record_ref?, dry_run?, allow_repeat? }
export async function onRequestPost({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);

  let p;
  try { p = await request.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const tpl = p.template ? byId(p.template) : null;
  const scope = await emailScope(env, me);
  if (!scope) return json({ error: 'You don’t have access to send emails. Ask an admin to turn it on in Team & permissions.' }, 403);
  if (scope === 'sponsors') {
    const testToSelf = p.template === 'test' && (p.recipients || []).every(r => clean(typeof r === 'string' ? r : r && r.email) === clean(me.email));
    if (!testToSelf && !(tpl && tpl.group === 'Sponsors')) return json({ error: 'You can only send emails from the Sponsors templates.' }, 403);
  }
  if (!env.RESEND_API_KEY) return json({ error: 'Email sending is not set up yet (missing RESEND_API_KEY).' }, 500);
  const subject = String(p.subject || tpl?.subject || '').slice(0, 300);
  const body = String(p.body || tpl?.body || '').slice(0, 30000);
  const marketing = !!(p.marketing ?? tpl?.marketing);
  if (!subject.trim() || !body.trim()) return json({ error: 'Add a subject and a message.' }, 400);

  // Clean, de-duplicate and validate the list.
  const seen = new Set(), invalid = [], list = [];
  for (const r of Array.isArray(p.recipients) ? p.recipients : []) {
    const email = clean(typeof r === 'string' ? r : r.email);
    if (!email) continue;
    if (!EMAIL_RE.test(email)) { invalid.push(email); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    list.push({ ...(typeof r === 'object' ? r : {}), email });
  }
  if (!list.length) return json({ error: 'No valid email addresses.', invalid }, 400);
  if (list.length > 1000) return json({ error: 'Send to 1,000 people or fewer at a time.' }, 400);

  // Skip people who unsubscribed (bulk emails only), and anyone already sent this same template.
  const suppressed = marketing ? await suppressedSet(env, list.map(r => r.email)) : new Set();
  let already = new Set();
  if (p.template && marketing && !p.allow_repeat && env.DB) {
    const r = await env.DB.prepare("SELECT DISTINCT to_email FROM email_log WHERE template = ? AND status IN ('sent','scheduled')").bind(p.template).all();
    already = new Set((r.results || []).map(x => x.to_email));
  }
  // Never email addresses that bounced before, or whose domain cannot receive mail.
  const bounced = await bouncedSet(env, list.map(r => r.email));
  const dead = await undeliverable(list.map(r => r.email).filter(e => !bounced.has(e) && !suppressed.has(e)));
  const blocked = e => suppressed.has(e) || bounced.has(e) || dead.has(e);
  const toSend = list.filter(r => !blocked(r.email) && !already.has(r.email));
  const skipped = {
    unsubscribed: list.filter(r => suppressed.has(r.email) && !bounced.has(r.email)).map(r => r.email),
    bounced_before: list.filter(r => bounced.has(r.email)).map(r => r.email),
    bad_address: [...dead].map(([email, why]) => ({ email, why })),
    already_sent: list.filter(r => !blocked(r.email) && already.has(r.email)).map(r => r.email),
    invalid,
  };
  let when = null;
  if (p.scheduled_at) {
    const t = new Date(p.scheduled_at);
    if (isNaN(t)) return json({ error: 'That send time is not valid.' }, 400);
    if (t.getTime() < Date.now() + 60_000) return json({ error: 'Pick a send time at least a minute from now.' }, 400);
    if (t.getTime() > Date.now() + 30 * 86400_000) return json({ error: 'Emails can be scheduled up to 30 days ahead.' }, 400);
    when = t.toISOString();
  }
  // {{pass_block}} adds each car's check-in QR pass (looked up per person, so these go 20 at a time).
  const usesPass = /\{\{\s*pass_block\s*\}\}/.test(body);
  if (usesPass && toSend.length > 20 && !p.dry_run) return json({ error: 'Emails with check-in passes go 20 at a time.' }, 400);
  if (p.dry_run) return json({ ok: true, will_send: toSend.length, skipped });

  const origin = new URL(request.url).origin;
  const logoUrl = `${origin}/email/logo.png`;
  const messages = [];
  for (const r of toSend) {
    const data = { ...(p.fields || {}), ...r };
    if (usesPass) data.pass_block = passBlock(origin, await findPass(env, r.email, { eventId: r.event_id || p.fields?.event_id, submissionId: r.submission_id }));
    messages.push(await buildMessage(env, { to: r.email, subject, body, data, marketing, logoUrl, style: 'branded' }));
  }
  if (when) {
    // Scheduled: the emails are built now and queued in D1; the Worker's every-minute timer sends them on time.
    const rows = [];
    for (let i = 0; i < messages.length; i += 50) {
      const jobId = crypto.randomUUID(), chunk = messages.slice(i, i + 50);
      await env.DB.prepare('INSERT INTO email_jobs (id, run_at, payload, created_by) VALUES (?,?,?,?)').bind(jobId, when, JSON.stringify({ messages: chunk }), me.email).run();
      chunk.forEach(m => rows.push({ sent_by: me.id, sent_by_email: me.email, to: m.to[0], subject: m.subject, template: p.template || 'custom', category: tpl?.group || p.category || null, record_ref: p.record_ref || null, status: 'scheduled', resend_id: 'job:' + jobId, scheduled_at: when }));
    }
    await logResults(env, rows);
    return json({ ok: true, sent: rows.length, scheduled_at: when, failed: [], skipped });
  }
  const results = await sendBatch(env, messages);
  await logResults(env, results.map((x, i) => ({
    sent_by: me.id, sent_by_email: me.email, to: x.to, subject: messages[i].subject, template: p.template || 'custom',
    category: tpl?.group || p.category || null, record_ref: p.record_ref || null,
    status: x.queued ? 'scheduled' : x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error, scheduled_at: x.scheduled_at || null,
  })));
  const failed = results.filter(x => !x.ok);
  const queued = results.filter(x => x.queued).length;
  return json({ ok: failed.length === 0, sent: results.length - failed.length - queued, queued, scheduled_at: when, failed, skipped });
}
