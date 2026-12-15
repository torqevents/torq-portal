// Careers: virtual interview scheduling.
// The team picks two times when moving an applicant to Interview. The applicant gets a branded email
// with one button per time, opens /interview, and confirms one (a tap on a page, not the email link
// itself, so email security scanners that open links can't book a time by accident).
//
// Team (Bearer token, MFA):  POST /api/email/interview  { app_id, slots: [local, local], minutes, link, preview? }
//                            GET  /api/email/interview?app_id=…   -> latest invite for that applicant
// Public (token from email): GET  /api/interview?t=…               -> the two times
//                            POST /api/interview  { t, pick: 0 | 1 | 'none' }
//                            GET  /api/interview/ics?t=…           -> calendar file for the booked time

import { json, requireTeam, buildMessage, sendBatch, logResults, clean, bouncedSet } from '../lib/server.js';
import { byId } from '../lib/templates.js';

const TZ = 'America/New_York';
const MINUTES = [15, 20, 30, 45, 60];
const now = () => new Date().toISOString();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randToken = () => hex(crypto.getRandomValues(new Uint8Array(24)));
const rid = () => 'iv_' + randToken().slice(0, 16);

// Offset of Eastern Time from UTC at a moment, in ms (EST -5h, EDT -4h).
function etOffset(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - d.getTime();
}
// "2026-12-18T14:00" read as Eastern Time -> Date
function fromET(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m) return null;
  const wall = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  let d = new Date(wall - etOffset(new Date(wall)));
  const o2 = etOffset(d); if (wall - o2 !== d.getTime()) d = new Date(wall - o2);
  return isNaN(d) ? null : d;
}
export const fmtSlot = iso => {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }) + ' at ' +
    d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) + ' ET';
};

async function sb(env, path) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } });
  return r.ok ? r.json() : [];
}
const base = (env, request) => (env.PORTAL_URL || new URL(request.url).origin).replace(/\/$/, '');
const logo = (env, request) => base(env, request) + '/email/logo.png';

async function pickEmail(env, request, inv, token) {
  const tpl = byId('careers_interview_pick');
  const slots = JSON.parse(inv.slots);
  const u = i => `${base(env, request)}/interview?t=${token}&pick=${i}`;
  return buildMessage(env, { to: inv.email, subject: tpl.subject, body: tpl.body, logoUrl: logo(env, request),
    data: { name: inv.name, role: inv.role, minutes: inv.minutes, slot_1: fmtSlot(slots[0]), slot_2: fmtSlot(slots[1]), pick_1: u(0), pick_2: u(1) } });
}

/* ---------------- team ---------------- */
export async function onRequestPost({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const appId = String(p.app_id || '');
  if (!/^[0-9a-z-]{8,64}$/i.test(appId)) return json({ error: 'Bad application id' }, 400);
  const slots = (Array.isArray(p.slots) ? p.slots : []).map(fromET);
  if (slots.length !== 2 || slots.some(s => !s)) return json({ error: 'Pick two dates and times.' }, 400);
  if (slots.some(s => s.getTime() < Date.now() + 15 * 60e3)) return json({ error: 'Both times need to be in the future.' }, 400);
  if (slots[0].getTime() === slots[1].getTime()) return json({ error: 'Pick two different times.' }, 400);
  slots.sort((a, b) => a - b);
  const minutes = MINUTES.includes(+p.minutes) ? +p.minutes : 30;
  let link = String(p.link || '').trim();
  if (link && !/^https:\/\/[^\s<>"]+$/i.test(link)) return json({ error: 'The video link must start with https://' }, 400);

  const app = (await sb(env, `careers_applications?id=eq.${appId}&select=id,email,full_name,job_id`))[0];
  if (!app || !app.email) return json({ error: 'Could not find that application.' }, 404);
  const job = app.job_id ? (await sb(env, `careers_jobs?id=eq.${app.job_id}&select=title`))[0] : null;
  const inv = { id: rid(), app_id: app.id, email: clean(app.email), name: app.full_name || '', role: (job && job.title) || 'the open role',
    slots: JSON.stringify(slots.map(s => s.toISOString())), minutes, link: link || null };

  if (p.preview) {
    const msg = await pickEmail(env, request, inv, 'preview');
    const prior = await env.DB.prepare("SELECT 1 FROM careers_interviews WHERE app_id = ? AND status != 'replaced'").bind(app.id).first();
    return json({ ok: true, preview: true, to: inv.email, subject: msg.subject, html: msg.html, already: !!prior });
  }
  if ((await bouncedSet(env, [inv.email])).size) return json({ ok: false, error: 'This address bounced before, so no email was sent.' });

  const token = randToken();
  const msg = await pickEmail(env, request, inv, token);
  const [x] = await sendBatch(env, [msg]);
  await logResults(env, [{ sent_by: me.id, sent_by_email: me.email, to: inv.email, subject: msg.subject, template: 'careers_interview_pick', category: 'Automatic',
    record_ref: `careers_applications:${app.id}`, status: x.queued ? 'scheduled' : x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error, scheduled_at: x.scheduled_at || null }]);
  if (!x.ok) return json({ ok: false, error: x.error || 'The email did not send. Try again.' });
  // A new invite replaces any earlier one, so old links stop working.
  await env.DB.batch([
    env.DB.prepare("UPDATE careers_interviews SET status = 'replaced' WHERE app_id = ? AND status IN ('sent','neither')").bind(app.id),
    env.DB.prepare('INSERT INTO careers_interviews (id, app_id, email, name, role, slots, minutes, link, token_hash, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(inv.id, inv.app_id, inv.email, inv.name, inv.role, inv.slots, inv.minutes, inv.link, await sha(token), me.email, now()),
  ]);
  return json({ ok: true, to: inv.email, queued: !!x.queued });
}

export async function onRequestGet({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const appId = new URL(request.url).searchParams.get('app_id') || '';
  const r = await env.DB.prepare("SELECT * FROM careers_interviews WHERE app_id = ? AND status != 'replaced' ORDER BY created_at DESC LIMIT 1").bind(appId).first();
  if (!r) return json({ invite: null });
  const slots = JSON.parse(r.slots);
  return json({ invite: { status: r.status, slots: slots.map(s => ({ iso: s, label: fmtSlot(s) })), chosen: r.chosen, chosen_at: r.chosen_at, minutes: r.minutes, link: r.link, created_at: r.created_at, created_by: r.created_by } });
}

/* ---------------- applicant ---------------- */
async function byToken(env, t) {
  if (!/^[a-f0-9]{48}$/.test(String(t || ''))) return null;
  return env.DB.prepare('SELECT * FROM careers_interviews WHERE token_hash = ?').bind(await sha(t)).first();
}
const view = r => {
  const slots = JSON.parse(r.slots);
  return { first_name: String(r.name || '').trim().split(/\s+/)[0] || '', role: r.role, minutes: r.minutes, status: r.status, chosen: r.chosen,
    slots: slots.map(s => ({ label: fmtSlot(s), past: new Date(s).getTime() < Date.now() })), link: r.status === 'booked' ? r.link || null : null };
};

export async function publicInfo({ request, env }) {
  const r = await byToken(env, new URL(request.url).searchParams.get('t'));
  if (!r || r.status === 'replaced') return json({ error: 'This interview link is no longer active. Check your inbox for a newer email from TorqEvents, or reply to it and we’ll help.' }, 404);
  return json(view(r));
}

export async function publicPick({ request, env }) {
  const o = request.headers.get('origin');
  if (o && new URL(o).host !== new URL(request.url).host) return json({ error: 'Bad origin' }, 403);
  const p = await request.json().catch(() => ({}));
  const r = await byToken(env, p.t);
  if (!r || r.status === 'replaced') return json({ error: 'This interview link is no longer active.' }, 404);
  if (r.status === 'booked') return json({ error: 'You already picked a time. Reply to your confirmation email if you need to change it.', ...view(r) }, 409);
  const slots = JSON.parse(r.slots);
  const team = env.TEAM_ALERT_TO || env.MAIL_REPLY_TO;
  const lg = logo(env, request);

  if (p.pick === 'none') {
    await env.DB.prepare("UPDATE careers_interviews SET status = 'neither', chosen_at = ? WHERE id = ?").bind(now(), r.id).run();
    if (team) await sendBatch(env, [await buildMessage(env, { to: team, logoUrl: lg, subject: `${r.name}: neither interview time works`,
      body: `**${r.name}** (${r.email}) says neither interview time works for the **${r.role}** role.\n\nThe times offered were ${fmtSlot(slots[0])} and ${fmtSlot(slots[1])}.\n\nOpen their application in Careers and send two new times.\n\n[Open Careers](${base(env, request)}/careers.html#admin)` })]).catch(() => {});
    return json({ ok: true, ...view({ ...r, status: 'neither' }) });
  }
  const i = Number(p.pick);
  if (i !== 0 && i !== 1) return json({ error: 'Pick one of the two times.' }, 400);
  if (new Date(slots[i]).getTime() < Date.now()) return json({ error: 'That time has already passed. Pick the other one, or tap Neither time works.' }, 400);
  // Only one booking per invite, even if two taps race.
  const u = await env.DB.prepare("UPDATE careers_interviews SET status = 'booked', chosen = ?, chosen_at = ? WHERE id = ? AND status IN ('sent','neither')").bind(i, now(), r.id).run();
  if (!u.meta.changes) return json({ error: 'You already picked a time.' }, 409);

  const slot = fmtSlot(slots[i]);
  const tpl = byId('careers_interview_booked');
  const icsUrl = `${base(env, request)}/api/interview/ics?t=${p.t}`;
  const mails = [await buildMessage(env, { to: r.email, subject: tpl.subject, body: tpl.body, logoUrl: lg,
    data: { name: r.name, role: r.role, minutes: r.minutes, slot, ics_url: icsUrl,
      join_line: r.link ? `[Join the video interview](${r.link})` : 'We’ll email you the video link before the interview.' } })];
  if (team) mails.push(await buildMessage(env, { to: team, logoUrl: lg, subject: `Interview booked: ${r.name}, ${slot}`,
    body: `**${r.name}** (${r.email}) picked **${slot}** for their **${r.role}** interview (${r.minutes} minutes).\n\n${r.link ? `Video link sent to them: ${r.link}` : 'No video link was added, so send them one before the interview.'}\n\n[Open Careers](${base(env, request)}/careers.html#admin)` }));
  const res = await sendBatch(env, mails).catch(() => []);
  await logResults(env, [{ to: r.email, subject: mails[0].subject, template: 'careers_interview_booked', category: 'Automatic', record_ref: `careers_applications:${r.app_id}`,
    status: res[0] && res[0].ok ? 'sent' : 'failed', resend_id: res[0] && res[0].id, error: res[0] && res[0].error }]).catch(() => {});
  return json({ ok: true, ...view({ ...r, status: 'booked', chosen: i }), link: r.link || null });
}

export async function publicIcs({ request, env }) {
  const t = new URL(request.url).searchParams.get('t');
  const r = await byToken(env, t);
  if (!r || r.status !== 'booked') return new Response('This interview has no confirmed time yet.', { status: 404 });
  const start = new Date(JSON.parse(r.slots)[r.chosen]), end = new Date(start.getTime() + r.minutes * 60e3);
  const st = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const escI = s => String(s || '').replace(/[\\;,]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TorqEvents//Careers//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${r.id}@torqevents.com`, `DTSTAMP:${st(new Date())}`, `DTSTART:${st(start)}`, `DTEND:${st(end)}`,
    `SUMMARY:${escI('TorqEvents interview: ' + r.role)}`,
    `DESCRIPTION:${escI(r.link ? 'Join the video interview: ' + r.link : 'TorqEvents will email you the video link before the interview.')}`,
    ...(r.link ? [`URL:${r.link}`, `LOCATION:${escI(r.link)}`] : ['LOCATION:Video call']),
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  return new Response(ics, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="torqevents-interview.ics"', 'cache-control': 'no-store' } });
}
