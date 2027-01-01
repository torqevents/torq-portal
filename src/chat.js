// TORQ Team Hub: Messages (direct messages and group chats) and Meetings (scheduled video calls inside the portal).
//
// Security
// - Every request needs the Team Hub sign-in with two-step (requireTeam rejects anything below aal2).
// - Message text, files, meeting agendas, notes and action items are encrypted with AES-256-GCM before they
//   reach the database. The key never leaves the Worker: MSG_KEY if it is set, otherwise one derived (HKDF)
//   from the Worker's existing UNSUBSCRIBE_SECRET. Each stored value records which key sealed it.
// - Video and audio go straight between people's browsers over WebRTC, which is always encrypted (DTLS-SRTP).
//   The Worker only passes the short connection handshakes between them and deletes them after the call.
// - Messages can be unsent by their sender for 5 minutes. After that, only admins can remove them.
//   Unsending wipes the text and file from the database, not just hides them.
// - Direct messages and group chats are private to the people in them, admins included. Admins can see every meeting.
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';
import * as live from './live.js';

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const ET = 'America/New_York';
const UNSEND_MS = 5 * 60 * 1000;
const NUDGE_AFTER_MS = 3 * 60 * 60 * 1000;
const MAX_FILE = 1024 * 1024; // 1 MB per attachment (stored encrypted in D1, wiped after 30 days)
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const first = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/* ---------------- encryption ---------------- */
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const KEYS = {};
async function keyFor(env, ver) {
  if (KEYS[ver]) return KEYS[ver];
  let raw;
  if (ver === 'k2') { if (!env.MSG_KEY) throw new Error('nokey'); raw = env.MSG_KEY; }
  else { if (!env.UNSUBSCRIBE_SECRET) throw new Error('nokey'); raw = env.UNSUBSCRIBE_SECRET; }
  const base = await crypto.subtle.importKey('raw', enc.encode(raw), 'HKDF', false, ['deriveKey']);
  KEYS[ver] = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('torq-hub-chat-v1'), info: enc.encode('messages') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return KEYS[ver];
}
const curVer = env => env.MSG_KEY ? 'k2' : 'k1';
export async function seal(env, text) {
  if (text == null || text === '') return null;
  const ver = curVer(env), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(env, ver), enc.encode(String(text))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return ver + ':' + b64(out);
}
export async function open(env, s) {
  if (!s) return null;
  const i = s.indexOf(':'); if (i < 0) return null;
  try {
    const u = unb64(s.slice(i + 1));
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, await keyFor(env, s.slice(0, i)), u.slice(12)));
  } catch { return null; }
}

/* ---------------- people ---------------- */
async function rosterFromSupabase(env, me) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?select=*&order=name`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` } });
  const rows = r.ok ? await r.json() : [];
  return rows.map(x => ({ id: x.id, name: x.name || x.email, email: x.email, title: x.title || x.job_title || '', admin: x.role === 'admin' || !!x.is_super }));
}
// Where someone is today: an approved travel notice with a time zone, otherwise Atlanta.
async function zones(env) {
  const t = new Date().toISOString().slice(0, 10);
  const rows = await all(env, "SELECT user_id, timezone, country FROM hub_timeoff WHERE kind = 'travel' AND status = 'approved' AND starts_on <= ? AND ends_on >= ? AND timezone IS NOT NULL AND timezone != ''", t, t);
  const z = {}; rows.forEach(r => z[r.user_id] = { tz: r.timezone, country: r.country }); return z;
}
const tzOf = (z, id) => (z[id] && z[id].tz) || ET;
const localYmd = (tz, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const localHour = (tz, d = new Date()) => +new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hour12: false }).format(d) % 24;
const fmtIn = (iso, tz, o) => new Date(iso).toLocaleString('en-US', { timeZone: tz, ...o });

/* ---------------- channels ---------------- */
const dmId = (a, b) => 'dm:' + [a, b].sort().join(':');
// Where a meeting gets posted when nobody picked a chat: the one-on-one chat for a 1:1 meeting,
// a group chat with exactly the same people, otherwise each person's one-on-one chat with the organizer.
async function meetingChats(env, me, invitees) {
  const others = invitees.filter(x => x !== me.id);
  if (!others.length) return [];
  if (others.length > 1) {
    const want = [...invitees].sort().join(',');
    const groups = await all(env, "SELECT id, members FROM hub_channels WHERE kind = 'group'");
    const g = groups.find(x => { try { return JSON.parse(x.members || '[]').slice().sort().join(',') === want; } catch (e) { return false; } });
    if (g) return [g.id];
  }
  const ids = [];
  for (const o of others) { const cid = dmId(me.id, o); await run(env, "INSERT OR IGNORE INTO hub_channels (id, kind, members, created_by) VALUES (?, 'dm', ?, ?)", cid, JSON.stringify([me.id, o].sort()), me.id); ids.push(cid); }
  return ids;
}
async function postMeeting(env, ctx, me, chats, text, meetingId) {
  const T = new Date().toISOString();
  for (const cid of chats) {
    await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, meeting_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', uid(), cid, me.id, me.name, await seal(env, text), meetingId, T);
    const c = await first(env, 'SELECT * FROM hub_channels WHERE id = ?', cid);
    if (c && ctx.ctx) ctx.ctx.waitUntil(membersOf(env, c).then(to => live.notify(env, to.filter(x => x !== me.id), { t: 'msg', c: cid, from: me.id })));
  }
}

function canSee(c, me) {
  if (!c || c.archived) return false;
  const m = J(c.members, []);
  if (c.kind === 'dm' || c.kind === 'group') return m.includes(me.id);
  if (c.kind === 'meet') return m.includes(me.id) || me.admin;
  return !!c.everyone || m.includes(me.id) || me.admin;
}
function canPost(c, me) { return canSee(c, me) && !(c.admin_post && !me.admin) && c.kind !== 'channel'; }
async function membersOf(env, c) {
  if (c.everyone) return (await all(env, 'SELECT id FROM hub_people')).map(r => r.id);
  return J(c.members, []);
}

async function mailTo(env, people, subject, body, ref, by) {
  if (!people.length || !(env.RESEND_API_KEY || env.BREVO_API_KEY || env.SMTP2GO_API_KEY)) return;
  const logoUrl = `${env.PORTAL_URL || 'https://portal.torqevents.com'}/email/logo.png`;
  const msgs = [];
  for (const p of people) if (p.email) msgs.push(await buildMessage(env, { to: p.email, subject, body, data: { name: p.name || '' }, logoUrl }));
  if (!msgs.length) return;
  const res = await sendBatch(env, msgs);
  await logResults(env, res.map((x, i) => ({ sent_by: by ? by.id : null, sent_by_email: by ? by.email : 'system', to: x.to, subject: msgs[i].subject, template: 'hub-chat', category: 'Team Hub', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error }))).catch(() => {});
}

async function msgOut(env, m, me) {
  const unsent = !!m.unsent_at;
  return {
    id: m.id, channel_id: m.channel_id, user_id: m.user_id, user_name: m.user_name, created_at: m.created_at, meeting_id: m.meeting_id,
    text: unsent ? null : await open(env, m.body), unsent, unsent_by_admin: unsent && m.unsent_by !== m.user_id,
    file: !unsent && m.file_name ? { name: await open(env, m.file_name), type: m.file_type, size: m.file_size } : (!unsent && m.file_type === 'expired' ? { expired: true } : null),
    can_unsend: !unsent && m.user_id === me.id && (me.admin || Date.now() - new Date(m.created_at).getTime() < UNSEND_MS),
    unsend_until: m.user_id === me.id && !me.admin ? new Date(new Date(m.created_at).getTime() + UNSEND_MS).toISOString() : null,
  };
}

/* ---------------- ICS links (signed, so the email link works without signing in) ---------------- */
async function sign(env, s) {
  const k = await crypto.subtle.importKey('raw', enc.encode((env.UNSUBSCRIBE_SECRET || env.MSG_KEY || 'torq') + ':ics'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(s)))].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
const icsDate = iso => iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
export async function ics(ctx) {
  const { request, env } = ctx, u = new URL(request.url), id = u.searchParams.get('m') || '', t = u.searchParams.get('t') || '';
  if (!id || t !== await sign(env, id)) return new Response('Link not valid', { status: 404 });
  const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ? AND cancelled = 0', id);
  if (!m) return new Response('This meeting was cancelled', { status: 404 });
  const end = new Date(new Date(m.starts_at).getTime() + (m.mins || 30) * 60000).toISOString();
  const join = `${env.PORTAL_URL || 'https://portal.torqevents.com'}/hub#/meetings/${m.id}`;
  const esc = s => String(s || '').replace(/[\\;,]/g, c => '\\' + c).replace(/\n/g, '\\n');
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TorqEvents//Team Hub//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${m.id}@torqevents.com`, `DTSTAMP:${icsDate(now())}`, `DTSTART:${icsDate(m.starts_at)}`, `DTEND:${icsDate(end)}`,
    `SUMMARY:${esc(m.title)}`, `DESCRIPTION:${esc('Join in the TORQ Team Hub: ' + join)}`, `URL:${join}`, 'LOCATION:TORQ Team Hub', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:Meeting in 15 minutes', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  return new Response(body, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="torq-meeting.ics"` } });
}

/* ---------------- meetings helpers ---------------- */
async function meetingOut(env, m, me) {
  const live = await all(env, 'SELECT user_id, user_name FROM hub_rtc_peers WHERE meeting_id = ? AND seen_at > ?', m.id, new Date(Date.now() - 45000).toISOString());
  return {
    id: m.id, title: m.title, starts_at: m.starts_at, mins: m.mins, invitees: J(m.invitees, []), channel_id: m.channel_id, created_by: m.created_by, created_by_name: m.created_by_name,
    agenda: J(await open(env, m.agenda), []), notes: await open(env, m.notes) || '', notes_at: m.notes_at, items: J(await open(env, m.items), []),
    ended_at: m.ended_at, cancelled: !!m.cancelled, live: live.map(p => ({ id: p.user_id, name: p.user_name })),
    can_manage: me.admin || m.created_by === me.id,
  };
}
const canMeet = (m, me) => m && (me.admin || m.created_by === me.id || J(m.invitees, []).includes(me.id));
async function iceServers(env) {
  const list = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  if (env.TURN_KEY_ID && env.TURN_KEY_TOKEN) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, { method: 'POST', headers: { authorization: `Bearer ${env.TURN_KEY_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 14400 }) });
      if (r.ok) { const j = await r.json(); return j.iceServers ? [].concat(j.iceServers) : list; }
    } catch {}
  }
  return list;
}

async function inviteEmails(env, m, people, me, z, kind) {
  const join = `${env.PORTAL_URL || 'https://portal.torqevents.com'}/hub#/meetings/${m.id}`;
  const cal = `${env.PORTAL_URL || 'https://portal.torqevents.com'}/api/meet-ics?m=${m.id}&t=${await sign(env, m.id)}`;
  for (const p of people) {
    const tz = tzOf(z, p.id);
    const when = fmtIn(m.starts_at, ET, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
    const local = tz !== ET ? `\nThat's ${fmtIn(m.starts_at, tz, { weekday: 'long', hour: 'numeric', minute: '2-digit' })} where you are.` : '';
    const body = kind === 'reminder'
      ? `Hi {{first_name}},\n\n**${m.title}** starts in 15 minutes (${when}).${local}\n\n[Join the meeting](${join})\n\nBest regards,\nThe TorqEvents Team`
      : kind === 'cancel'
        ? `Hi {{first_name}},\n\n**${m.title}** on ${when} has been cancelled by ${me.name}.\n\nBest regards,\nThe TorqEvents Team`
      : kind === 'removed'
        ? `Hi {{first_name}},\n\n${me.name} took you off **${m.title}** (${when}). You don’t need to join.\n\nBest regards,\nThe TorqEvents Team`
      : kind === 'update'
        ? `Hi {{first_name}},\n\n${me.name} changed a meeting you’re in. Here are the new details:\n\n**${m.title}**\n${when} · ${m.mins} minutes${local}\n\n[Join the meeting](${join})\n\nUpdate your calendar: ${cal}\n\nBest regards,\nThe TorqEvents Team`
        : `Hi {{first_name}},\n\n${me.name} invited you to a meeting in the TORQ Team Hub.\n\n**${m.title}**\n${when} · ${m.mins} minutes${local}\n\n[Join the meeting](${join})\n\nAdd it to your calendar: ${cal}\n\nYou'll also get a reminder 15 minutes before it starts.\n\nBest regards,\nThe TorqEvents Team`;
    const subject = kind === 'reminder' ? `Starting in 15 minutes: ${m.title}` : kind === 'cancel' ? `Cancelled: ${m.title}` : kind === 'removed' ? `You’re off: ${m.title}` : kind === 'update' ? `Meeting changed: ${m.title}` : `Meeting invite: ${m.title}`;
    await mailTo(env, [p], subject, body, 'meeting:' + m.id, me);
  }
}

/* ---------------- routes ---------------- */
export async function route(ctx, path) {
  const { request, env } = ctx;
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const method = request.method, url = new URL(request.url);
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  const T = now();
  try {
    await keyFor(env, curVer(env));
  } catch { return json({ error: 'Messages aren’t set up yet: the encryption key is missing.' }, 500); }

  try {
    // ── Boot: channels I can see (with unread counts), the team, who's online and on the clock ──
    if (path === 'boot') {
      const roster = await rosterFromSupabase(env, me);
      const stmts = roster.map(p => env.DB.prepare('INSERT INTO hub_people (id, name, email, admin) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, admin = excluded.admin').bind(p.id, p.name, p.email, p.admin ? 1 : 0));
      stmts.push(env.DB.prepare('UPDATE hub_people SET seen_at = ? WHERE id = ?').bind(T, me.id));
      if (stmts.length) await env.DB.batch(stmts);
      return json(await state(env, me, roster));
    }
    // Find a teammate by name (at least 2 letters). This is how non-admins start a new chat.
    if (path === 'people' && method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim().slice(0, 40);
      if (q.length < 2) return json({ people: [] });
      const rows = await all(env, "SELECT id, name, admin, seen_at FROM hub_people WHERE id != ? AND name LIKE ? ESCAPE '\\' ORDER BY name LIMIT 8", me.id, '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%');
      const z = await zones(env);
      return json({ people: rows.map(p => ({ id: p.id, name: p.name, admin: !!p.admin, online: p.seen_at && Date.now() - new Date(p.seen_at).getTime() < 120000, tz: tzOf(z, p.id) })) });
    }
    if (path === 'state') {
      await run(env, 'UPDATE hub_people SET seen_at = ? WHERE id = ?', T, me.id);
      return json(await state(env, me));
    }

    // ── Messages in one conversation ──
    if (path === 'msgs' && method === 'GET') {
      const cid = url.searchParams.get('c') || '';
      const c = await first(env, 'SELECT * FROM hub_channels WHERE id = ?', cid);
      if (!canSee(c, me)) return json({ error: 'You don’t have access to that conversation.' }, 403);
      const after = url.searchParams.get('after');
      const rows = after
        ? await all(env, 'SELECT * FROM hub_msgs WHERE channel_id = ? AND (created_at > ? OR unsent_at > ?) ORDER BY created_at ASC LIMIT 200', cid, after, after)
        : (await all(env, 'SELECT * FROM hub_msgs WHERE channel_id = ? ORDER BY created_at DESC LIMIT 80', cid)).reverse();
      // Recently unsent messages, so other open windows clear them too.
      const unsent = after ? [] : [];
      const members = await membersOf(env, c);
      const isMember = members.includes(me.id);
      // Only conversation members leave a read receipt (an admin looking in from outside doesn't).
      if (isMember) {
        const prev = await first(env, 'SELECT read_at FROM hub_reads WHERE user_id = ? AND channel_id = ?', me.id, cid);
        const lastIn = await first(env, 'SELECT MAX(created_at) AS t FROM hub_msgs WHERE channel_id = ? AND user_id != ?', cid, me.id);
        await run(env, 'INSERT INTO hub_reads (user_id, channel_id, read_at) VALUES (?, ?, ?) ON CONFLICT(user_id, channel_id) DO UPDATE SET read_at = excluded.read_at', me.id, cid, T);
        // Tell the senders right away that it's been read. An admin's read is only shown to other admins.
        if (lastIn && lastIn.t && (!prev || prev.read_at < lastIn.t) && !c.everyone) {
          const others = members.filter(x => x !== me.id);
          const ppl = others.length ? await all(env, `SELECT id, admin FROM hub_people WHERE id IN (${others.map(() => '?').join(',')})`, ...others) : [];
          const to = ppl.filter(p => !me.admin || p.admin).map(p => p.id);
          ctx.ctx && ctx.ctx.waitUntil(live.notify(env, to, { t: 'read', c: cid }));
        }
      }
      // Read receipts: who in this conversation has read up to when. Not for big everyone-channels.
      // Non-admins never see when an admin read something.
      let reads = [];
      if (!c.everyone) {
        const rr = await all(env, `SELECT r.user_id, r.read_at, p.name, p.admin FROM hub_reads r JOIN hub_people p ON p.id = r.user_id WHERE r.channel_id = ? AND r.user_id != ?`, cid, me.id);
        reads = rr.filter(r => members.includes(r.user_id) && (me.admin || !r.admin)).map(r => ({ id: r.user_id, name: r.name, at: r.read_at }));
      }
      const out = []; for (const m of rows) out.push(await msgOut(env, m, me));
      return json({ msgs: out.concat(unsent), at: T, can_post: canPost(c, me), reads });
    }

    // ── Send ──
    if (path === 'send' && method === 'POST') {
      let cid = String(body.c || '');
      if (cid.startsWith('dm:') && cid.split(':').length === 2) {
        const other = cid.slice(3);
        const p = await first(env, 'SELECT id FROM hub_people WHERE id = ?', other);
        if (!p || other === me.id) return json({ error: 'Pick someone on the team.' }, 400);
        cid = dmId(me.id, other);
        await run(env, "INSERT OR IGNORE INTO hub_channels (id, kind, members, created_by) VALUES (?, 'dm', ?, ?)", cid, JSON.stringify([me.id, other].sort()), me.id);
      }
      const c = await first(env, 'SELECT * FROM hub_channels WHERE id = ?', cid);
      if (!canPost(c, me)) return json({ error: c && c.admin_post ? 'Only admins can post here.' : 'You can’t post in that conversation.' }, 403);
      const text = String(body.text || '').slice(0, 4000).trim();
      let f = null;
      if (body.file && body.file.data) {
        const raw = String(body.file.data);
        const size = Math.floor(raw.length * 3 / 4);
        if (size > MAX_FILE) return json({ error: 'Files can be up to 1 MB.' }, 400);
        f = { name: String(body.file.name || 'file').slice(0, 160), type: String(body.file.type || 'application/octet-stream').slice(0, 100), size, data: raw };
      }
      if (!text && !f) return json({ error: 'Type a message first.' }, 400);
      const m = { id: uid(), channel_id: cid, user_id: me.id, user_name: me.name, created_at: T };
      await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, file_name, file_type, file_size, file_data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        m.id, cid, me.id, me.name, await seal(env, text), f ? await seal(env, f.name) : null, f ? f.type : null, f ? f.size : null, f ? await seal(env, f.data) : null, T);
      await run(env, 'INSERT INTO hub_reads (user_id, channel_id, read_at) VALUES (?, ?, ?) ON CONFLICT(user_id, channel_id) DO UPDATE SET read_at = excluded.read_at', me.id, cid, T);
      // Announcements: email everyone that something new was posted (the email doesn't include the text).
      if (c.admin_post && c.everyone && c.kind === 'channel') {
        const ppl = await all(env, 'SELECT id, name, email FROM hub_people WHERE id != ?', me.id);
        ctx.ctx && ctx.ctx.waitUntil(mailTo(env, ppl, `New announcement from ${me.name}`, `Hi {{first_name}},\n\n${me.name} posted a new announcement for the team.\n\n[Read it in the Team Hub](${env.PORTAL_URL || 'https://portal.torqevents.com'}/hub#/messages/announcements)\n\nBest regards,\nThe TorqEvents Team`, 'chat:' + cid, me));
      }
      ctx.ctx && ctx.ctx.waitUntil(membersOf(env, c).then(to => live.notify(env, to.filter(x => x !== me.id), { t: 'msg', c: cid, from: me.id })));
      return json({ msg: await msgOut(env, { ...m, body: await seal(env, text), file_name: f ? await seal(env, f.name) : null, file_type: f && f.type, file_size: f && f.size }, me), c: cid });
    }

    // ── Unsend: the sender for 5 minutes, admins any time. The text and file are wiped. ──
    if (path === 'unsend' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_msgs WHERE id = ?', String(body.id || ''));
      if (!m || m.unsent_at) return json({ error: 'That message is already gone.' }, 404);
      const c = await first(env, 'SELECT * FROM hub_channels WHERE id = ?', m.channel_id);
      if (!canSee(c, me)) return json({ error: 'Not allowed.' }, 403);
      const mine = m.user_id === me.id, fresh = Date.now() - new Date(m.created_at).getTime() < UNSEND_MS;
      // Nobody can remove someone else's message. You can unsend your own for 5 minutes (admins: any time).
      if (!mine) return json({ error: 'You can only unsend your own messages.' }, 403);
      if (!(me.admin || fresh)) return json({ error: 'Messages can only be unsent in the first 5 minutes.' }, 403);
      await run(env, 'UPDATE hub_msgs SET body = NULL, file_name = NULL, file_data = NULL, file_type = NULL, file_size = NULL, unsent_at = ?, unsent_by = ? WHERE id = ?', T, me.id, m.id);
      return json({ ok: true });
    }

    // ── Download an attachment (decrypted on the way out) ──
    if (path === 'file' && method === 'GET') {
      const m = await first(env, 'SELECT * FROM hub_msgs WHERE id = ?', url.searchParams.get('id') || '');
      const c = m && await first(env, 'SELECT * FROM hub_channels WHERE id = ?', m.channel_id);
      if (!m || m.unsent_at || !m.file_data || !canSee(c, me)) return json({ error: 'File not found.' }, 404);
      return json({ name: await open(env, m.file_name), type: m.file_type, data: await open(env, m.file_data) });
    }

    // ── Group chats: anyone picks two or more people. Private to the people in it (admins included). ──
    if (path === 'group' && method === 'POST') {
      const known = new Set((await all(env, 'SELECT id FROM hub_people')).map(r => r.id));
      const members = [...new Set((Array.isArray(body.members) ? body.members : []).map(String).filter(x => known.has(x) && x !== me.id))];
      if (members.length < 2) return json({ error: 'Pick at least two people for a group. For one person, send a direct message.' }, 400);
      const id = 'g-' + uid().slice(0, 12), all2 = members.concat(me.id);
      await run(env, "INSERT INTO hub_channels (id, kind, name, members, created_by) VALUES (?, 'group', ?, ?, ?)", id, String(body.name || '').trim().slice(0, 60) || null, JSON.stringify(all2), me.id);
      await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', uid(), id, me.id, me.name, await seal(env, `${me.name} started the group.`), T);
      return json({ id });
    }
    if (path === 'group/update' && method === 'POST') {
      const c = await first(env, "SELECT * FROM hub_channels WHERE id = ? AND kind = 'group'", String(body.id || ''));
      if (!canSee(c, me)) return json({ error: 'Group not found.' }, 404);
      const mem = J(c.members, []);
      if (body.name != null) await run(env, 'UPDATE hub_channels SET name = ? WHERE id = ?', String(body.name).trim().slice(0, 60) || null, c.id);
      if (Array.isArray(body.add) && body.add.length) {
        const known = new Set((await all(env, 'SELECT id FROM hub_people')).map(r => r.id));
        const next = [...new Set(mem.concat(body.add.map(String).filter(x => known.has(x))))];
        await run(env, 'UPDATE hub_channels SET members = ? WHERE id = ?', JSON.stringify(next), c.id);
        const names = (await all(env, `SELECT name FROM hub_people WHERE id IN (${body.add.map(() => '?').join(',')})`, ...body.add.map(String))).map(r => r.name).join(', ');
        if (names) await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', uid(), c.id, me.id, me.name, await seal(env, `${me.name} added ${names}.`), T);
      }
      if (body.leave) {
        await run(env, 'UPDATE hub_channels SET members = ? WHERE id = ?', JSON.stringify(mem.filter(x => x !== me.id)), c.id);
        await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', uid(), c.id, me.id, me.name, await seal(env, `${me.name} left the group.`), T);
      }
      return json({ ok: true });
    }

    // ── Meetings ──
    if (path === 'meetings' && method === 'GET') {
      const rows = await all(env, 'SELECT * FROM hub_meetings WHERE cancelled = 0 AND starts_at > ? ORDER BY starts_at ASC LIMIT 200', new Date(Date.now() - 45 * 864e5).toISOString());
      const out = []; for (const m of rows) if (canMeet(m, me)) out.push(await meetingOut(env, m, me));
      return json({ meetings: out });
    }
    if (path === 'meeting' && method === 'GET') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', url.searchParams.get('id') || '');
      if (!canMeet(m, me) || m.cancelled) return json({ error: 'That meeting isn’t available.' }, 404);
      return json({ meeting: await meetingOut(env, m, me) });
    }
    if (path === 'meeting' && method === 'POST') {
      const title = String(body.title || '').trim().slice(0, 120);
      if (!title) return json({ error: 'Give the meeting a title.' }, 400);
      const starts = body.now ? T : new Date(body.starts_at || '').toISOString();
      if (!body.now && new Date(starts).getTime() < Date.now() - 5 * 60000) return json({ error: 'Pick a time in the future.' }, 400);
      const known = new Set((await all(env, 'SELECT id FROM hub_people')).map(r => r.id));
      const invitees = [...new Set((Array.isArray(body.invitees) ? body.invitees : []).map(String).filter(x => known.has(x)).concat(me.id))];
      if (invitees.length < 2 && !body.now) return json({ error: 'Invite at least one person.' }, 400);
      let channel = body.channel_id ? await first(env, 'SELECT * FROM hub_channels WHERE id = ?', String(body.channel_id)) : null;
      if (channel && (!canPost(channel, me) || channel.kind === 'channel')) channel = null;
      const id = uid(), mins = Math.min(240, Math.max(5, +body.mins || 30));
      const agenda = (Array.isArray(body.agenda) ? body.agenda : String(body.agenda || '').split('\n')).map(s => String(s).trim()).filter(Boolean).slice(0, 20);
      await run(env, 'INSERT INTO hub_meetings (id, title, starts_at, mins, agenda, invitees, channel_id, created_by, created_by_name, reminded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, title, starts, mins, await seal(env, JSON.stringify(agenda)), JSON.stringify(invitees), channel ? channel.id : null, me.id, me.name, body.now ? 1 : 0);
      // The meeting's own chat thread (encrypted like every other message)
      await run(env, "INSERT OR IGNORE INTO hub_channels (id, kind, name, members, created_by) VALUES (?, 'meet', ?, ?, ?)", 'meet:' + id, title, JSON.stringify(invitees), me.id);
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', id);
      // Post it in chat so people see it where they talk: the chat you picked, or their chats with you automatically.
      if (body.post !== false) {
        const chats = channel ? [channel.id] : await meetingChats(env, me, invitees);
        await postMeeting(env, ctx, me, chats, body.now ? `Started a meeting: ${title}` : `Scheduled a meeting: ${title}`, id);
      }
      if (body.email !== false) {
        const ppl = await all(env, `SELECT id, name, email FROM hub_people WHERE id IN (${invitees.map(() => '?').join(',')}) AND id != ?`, ...invitees, me.id);
        ctx.ctx && ctx.ctx.waitUntil(zones(env).then(z => body.now ? mailTo(env, ppl, `${me.name} started a meeting: ${title}`, `Hi {{first_name}},\n\n${me.name} started a meeting and wants you in it.\n\n[Join now](${env.PORTAL_URL || 'https://portal.torqevents.com'}/hub#/meetings/${id})\n\nBest regards,\nThe TorqEvents Team`, 'meeting:' + id, me) : inviteEmails(env, m, ppl, me, z, 'invite')));
      }
      return json({ id, meeting: await meetingOut(env, m, me) });
    }
    // Change a scheduled meeting: title, time, length, who's invited, agenda.
    // Emails only the people it affects: new invitees get an invite, removed people get a short note,
    // and everyone else hears about it only if the time, length or title changed (and "email" is on).
    if (path === 'meeting/update' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ? AND cancelled = 0', String(body.id || ''));
      if (!m) return json({ error: 'That meeting isn’t available.' }, 404);
      if (!(me.admin || m.created_by === me.id)) return json({ error: 'Only the organizer or an admin can change it.' }, 403);
      if (m.ended_at) return json({ error: 'This meeting already ended.' }, 400);
      const title = String(body.title ?? m.title).trim().slice(0, 120);
      if (!title) return json({ error: 'Give the meeting a title.' }, 400);
      const starts = body.starts_at ? new Date(body.starts_at).toISOString() : m.starts_at;
      if (starts !== m.starts_at && new Date(starts).getTime() < Date.now() - 5 * 60000) return json({ error: 'Pick a time in the future.' }, 400);
      const mins = Math.min(240, Math.max(5, +body.mins || m.mins));
      const known = new Set((await all(env, 'SELECT id FROM hub_people')).map(r => r.id));
      const oldInv = J(m.invitees, []);
      const invitees = Array.isArray(body.invitees) ? [...new Set(body.invitees.map(String).filter(x => known.has(x)).concat(m.created_by, oldInv.includes(me.id) ? [me.id] : []))] : oldInv;
      if (invitees.length < 2) return json({ error: 'Invite at least one person.' }, 400);
      const agenda = body.agenda === undefined ? null : (Array.isArray(body.agenda) ? body.agenda : String(body.agenda || '').split('\n')).map(x => String(x).trim()).filter(Boolean).slice(0, 20);
      const moved = starts !== m.starts_at;
      await run(env, `UPDATE hub_meetings SET title = ?, starts_at = ?, mins = ?, invitees = ?${agenda ? ', agenda = ?' : ''}${moved ? ', reminded = 0' : ''} WHERE id = ?`,
        ...[title, starts, mins, JSON.stringify(invitees)], ...(agenda ? [await seal(env, JSON.stringify(agenda))] : []), m.id);
      await run(env, 'UPDATE hub_channels SET name = ?, members = ? WHERE id = ?', title, JSON.stringify(invitees), 'meet:' + m.id);
      const nm = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', m.id);
      if (moved || title !== m.title || mins !== m.mins || invitees.join() !== oldInv.join()) {
        const when = new Date(starts).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
        const chats = m.channel_id ? [m.channel_id] : await meetingChats(env, me, invitees);
        await postMeeting(env, ctx, me, chats, moved ? `Moved the meeting “${title}” to ${when}` : `Updated the meeting: ${title}`, m.id);
      }
      if (body.email !== false && new Date(starts) > new Date()) {
        const added = invitees.filter(x => !oldInv.includes(x) && x !== me.id), gone = oldInv.filter(x => !invitees.includes(x) && x !== me.id);
        const kept = invitees.filter(x => oldInv.includes(x) && x !== me.id);
        const changed = moved || mins !== m.mins || title !== m.title;
        const get = async ids => ids.length ? all(env, `SELECT id, name, email FROM hub_people WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
        const [pa, pg, pk] = await Promise.all([get(added), get(gone), changed ? get(kept) : []]);
        ctx.ctx && ctx.ctx.waitUntil(zones(env).then(async z => { await inviteEmails(env, nm, pa, me, z, 'invite'); await inviteEmails(env, m, pg, me, z, 'removed'); await inviteEmails(env, nm, pk, me, z, 'update'); }));
      }
      return json({ ok: true, meeting: await meetingOut(env, nm, me) });
    }
    if (path === 'meeting/cancel' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', String(body.id || ''));
      if (!m || !(me.admin || m.created_by === me.id)) return json({ error: 'Only the organizer or an admin can cancel it.' }, 403);
      await run(env, 'UPDATE hub_meetings SET cancelled = 1 WHERE id = ?', m.id);
      const inv = J(m.invitees, []);
      const ppl = await all(env, `SELECT id, name, email FROM hub_people WHERE id IN (${inv.map(() => '?').join(',') || "''"}) AND id != ?`, ...inv, me.id);
      if (new Date(m.starts_at) > new Date()) ctx.ctx && ctx.ctx.waitUntil(zones(env).then(z => inviteEmails(env, m, ppl, me, z, 'cancel')));
      return json({ ok: true });
    }
    // Shared notes and action items, saved while the meeting runs.
    if (path === 'meeting/notes' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', String(body.id || ''));
      if (!canMeet(m, me)) return json({ error: 'Not allowed.' }, 403);
      if (body.notes != null) await run(env, 'UPDATE hub_meetings SET notes = ?, notes_at = ? WHERE id = ?', await seal(env, String(body.notes).slice(0, 20000)), T, m.id);
      if (Array.isArray(body.items)) {
        const items = body.items.slice(0, 40).map(x => ({ title: String(x.title || '').slice(0, 200), assignee_id: String(x.assignee_id || ''), assignee_name: String(x.assignee_name || ''), task_id: x.task_id || null })).filter(x => x.title);
        await run(env, 'UPDATE hub_meetings SET items = ?, notes_at = ? WHERE id = ?', await seal(env, JSON.stringify(items)), T, m.id);
      }
      return json({ ok: true, notes_at: T });
    }
    // End for everyone: action items become Team Hub tasks and a summary goes to the meeting's channel.
    if (path === 'meeting/end' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', String(body.id || ''));
      if (!m || !(me.admin || m.created_by === me.id)) return json({ error: 'Only the organizer or an admin can end it for everyone.' }, 403);
      const items = J(await open(env, m.items), []);
      let made = 0;
      for (const it of items) {
        if (it.task_id || !it.title) continue;
        const tid = uid();
        await run(env, "INSERT INTO hub_tasks (id, title, notes, assignee_id, assignee_name, created_by, created_by_name, priority, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'normal', 'todo', ?)", tid, it.title, `From the meeting “${m.title}”`, it.assignee_id || null, it.assignee_name || null, me.id, me.name, T);
        it.task_id = tid; made++;
      }
      await run(env, 'UPDATE hub_meetings SET ended_at = ?, items = ? WHERE id = ?', T, await seal(env, JSON.stringify(items)), m.id);
      await run(env, 'DELETE FROM hub_rtc_sig WHERE meeting_id = ?', m.id);
      if (m.channel_id) {
        const notes = await open(env, m.notes) || '';
        const lines = [`Meeting notes: ${m.title}`, notes.trim() ? notes.trim().slice(0, 1500) : 'No notes were taken.', items.length ? 'Action items:\n' + items.map(i => `• ${i.title}${i.assignee_name ? ' (' + i.assignee_name + ')' : ''}`).join('\n') : ''].filter(Boolean).join('\n\n');
        await run(env, 'INSERT INTO hub_msgs (id, channel_id, user_id, user_name, body, meeting_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', uid(), m.channel_id, me.id, me.name, await seal(env, lines), m.id, T);
      }
      return json({ ok: true, tasks: made });
    }

    // ── Video room: presence and connection handshakes (the call itself is peer to peer) ──
    if (path === 'rtc/join' && method === 'POST') {
      const m = await first(env, 'SELECT * FROM hub_meetings WHERE id = ?', String(body.m || ''));
      if (!canMeet(m, me) || m.cancelled) return json({ error: 'You’re not invited to this meeting.' }, 403);
      const peer = uid(), cutoff = new Date(Date.now() - 45000).toISOString();
      await run(env, 'DELETE FROM hub_rtc_peers WHERE meeting_id = ? AND seen_at < ?', m.id, cutoff);
      const peers = await all(env, 'SELECT peer_id, user_id, user_name FROM hub_rtc_peers WHERE meeting_id = ?', m.id);
      await run(env, 'INSERT INTO hub_rtc_peers (peer_id, meeting_id, user_id, user_name, joined_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)', peer, m.id, me.id, me.name, T, T);
      const last = await first(env, 'SELECT MAX(id) AS id FROM hub_rtc_sig');
      return json({ peer, peers, since: (last && last.id) || 0, ice: await iceServers(env) });
    }
    if (path === 'rtc/signal' && method === 'POST') {
      const p = await first(env, 'SELECT * FROM hub_rtc_peers WHERE peer_id = ? AND user_id = ?', String(body.p || ''), me.id);
      if (!p) return json({ error: 'Rejoin the meeting.' }, 409);
      const to = await first(env, 'SELECT peer_id FROM hub_rtc_peers WHERE peer_id = ? AND meeting_id = ?', String(body.to || ''), p.meeting_id);
      if (!to) return json({ ok: true, gone: true });
      const payload = JSON.stringify(body.payload || {}).slice(0, 60000);
      await run(env, 'INSERT INTO hub_rtc_sig (meeting_id, from_peer, to_peer, payload, created_at) VALUES (?, ?, ?, ?, ?)', p.meeting_id, p.peer_id, to.peer_id, payload, T);
      return json({ ok: true });
    }
    if (path === 'rtc/poll' && method === 'GET') {
      const p = await first(env, 'SELECT * FROM hub_rtc_peers WHERE peer_id = ? AND user_id = ?', url.searchParams.get('p') || '', me.id);
      if (!p) return json({ error: 'Rejoin the meeting.' }, 409);
      await run(env, 'UPDATE hub_rtc_peers SET seen_at = ? WHERE peer_id = ?', T, p.peer_id);
      const since = +url.searchParams.get('since') || 0;
      const sig = await all(env, 'SELECT id, from_peer, payload FROM hub_rtc_sig WHERE to_peer = ? AND id > ? ORDER BY id LIMIT 100', p.peer_id, since);
      if (sig.length) await run(env, 'DELETE FROM hub_rtc_sig WHERE to_peer = ? AND id <= ?', p.peer_id, sig[sig.length - 1].id);
      const peers = await all(env, 'SELECT peer_id, user_id, user_name FROM hub_rtc_peers WHERE meeting_id = ? AND seen_at > ? AND peer_id != ?', p.meeting_id, new Date(Date.now() - 45000).toISOString(), p.peer_id);
      const m = await first(env, 'SELECT notes_at, ended_at FROM hub_meetings WHERE id = ?', p.meeting_id);
      return json({ signals: sig.map(s => ({ id: s.id, from: s.from_peer, payload: J(s.payload, {}) })), peers, notes_at: m && m.notes_at, ended: !!(m && m.ended_at) });
    }
    if (path === 'rtc/leave' && method === 'POST') {
      await run(env, 'DELETE FROM hub_rtc_peers WHERE peer_id = ? AND user_id = ?', String(body.p || ''), me.id);
      await run(env, 'DELETE FROM hub_rtc_sig WHERE to_peer = ? OR from_peer = ?', String(body.p || ''), String(body.p || ''));
      return json({ ok: true });
    }

    return json({ error: 'Not found' }, 404);
  } catch (e) {
    return json({ error: e.message || 'Something went wrong.' }, 500);
  }
}

// Channels, unread counts and people, for the sidebar and badges.
async function state(env, me, roster) {
  const chans = (await all(env, "SELECT * FROM hub_channels WHERE archived = 0 AND kind IN ('dm','group')")).filter(c => canSee(c, me));
  const reads = {}; (await all(env, 'SELECT channel_id, read_at FROM hub_reads WHERE user_id = ?', me.id)).forEach(r => reads[r.channel_id] = r.read_at);
  const out = [];
  for (const c of chans) {
    const since = reads[c.id] || '1970';
    const u = await first(env, 'SELECT COUNT(*) AS n, MAX(created_at) AS last FROM hub_msgs WHERE channel_id = ? AND user_id != ? AND unsent_at IS NULL AND created_at > ?', c.id, me.id, since);
    const last = await first(env, 'SELECT MAX(created_at) AS t FROM hub_msgs WHERE channel_id = ?', c.id);
    out.push({ id: c.id, kind: c.kind, name: c.name, about: c.about, everyone: !!c.everyone, admin_post: !!c.admin_post, members: J(c.members, []), unread: u ? u.n : 0, last: last && last.t });
  }
  let people = roster ? roster.map(p => ({ id: p.id, name: p.name, title: p.title, admin: p.admin })) : (await all(env, 'SELECT id, name, admin FROM hub_people ORDER BY name')).map(p => ({ id: p.id, name: p.name, admin: !!p.admin }));
  if (!me.admin) {
    // No team directory for non-admins: only themselves and people they already share a chat or meeting with.
    const known = new Set([me.id]); out.forEach(c => c.members.forEach(id => known.add(id)));
    (await all(env, 'SELECT invitees, created_by FROM hub_meetings WHERE cancelled = 0 AND starts_at > ?', new Date(Date.now() - 45 * 864e5).toISOString())).forEach(m => { const inv = J(m.invitees, []); if (inv.includes(me.id) || m.created_by === me.id) { inv.forEach(id => known.add(id)); known.add(m.created_by); } });
    people = people.filter(p => known.has(p.id));
  }
  const seen = {}; (await all(env, 'SELECT id, seen_at FROM hub_people')).forEach(r => seen[r.id] = r.seen_at);
  const onClock = new Set((await all(env, 'SELECT user_id FROM hub_punches WHERE clock_out IS NULL')).map(r => r.user_id));
  const z = await zones(env);
  const live = await all(env, 'SELECT DISTINCT p.meeting_id AS id FROM hub_rtc_peers p JOIN hub_meetings m ON m.id = p.meeting_id WHERE p.seen_at > ? AND m.ended_at IS NULL', new Date(Date.now() - 45000).toISOString());
  return {
    me: { id: me.id, name: me.name, admin: me.admin },
    channels: out,
    people: people.map(p => ({ ...p, online: seen[p.id] && Date.now() - new Date(seen[p.id]).getTime() < 120000, on_clock: onClock.has(p.id), tz: tzOf(z, p.id) })),
    live_meetings: live.map(r => r.id),
    unsend_minutes: UNSEND_MS / 60000,
  };
}

/* ---------------- cron: unread reminders, meeting reminders, cleanup ---------------- */
export async function runChatJobs(env, when = new Date()) {
  const min = when.getUTCMinutes();
  try { await keyFor(env, curVer(env)); } catch { return; }
  // Every minute: meeting reminders 15 minutes before.
  const soon = await all(env, 'SELECT * FROM hub_meetings WHERE cancelled = 0 AND reminded = 0 AND ended_at IS NULL AND starts_at <= ? AND starts_at > ?', new Date(when.getTime() + 15 * 60000).toISOString(), new Date(when.getTime() - 5 * 60000).toISOString());
  if (soon.length) {
    const z = await zones(env);
    for (const m of soon) {
      await run(env, 'UPDATE hub_meetings SET reminded = 1 WHERE id = ?', m.id);
      const inv = J(m.invitees, []);
      const ppl = await all(env, `SELECT id, name, email FROM hub_people WHERE id IN (${inv.map(() => '?').join(',') || "''"})`, ...inv);
      await inviteEmails(env, m, ppl, { id: m.created_by, name: m.created_by_name, email: 'system' }, z, 'reminder');
    }
  }
  if (min % 10 !== 4) return;
  // Keep storage small: attachments are wiped 30 days after they're sent (the message itself stays),
  // and finished meetings' chat handshakes are removed.
  await run(env, "UPDATE hub_msgs SET file_data = NULL, file_name = NULL, file_type = 'expired', file_size = NULL WHERE file_data IS NOT NULL AND created_at < ?", new Date(when.getTime() - 30 * 864e5).toISOString());
  // Clean up old call handshakes and people who closed the tab.
  await run(env, 'DELETE FROM hub_rtc_sig WHERE created_at < ?', new Date(when.getTime() - 10 * 60000).toISOString());
  await run(env, 'DELETE FROM hub_rtc_peers WHERE seen_at < ?', new Date(when.getTime() - 10 * 60000).toISOString());

  // Unread reminders: a message unread for 3+ hours gets one email a day. Not while they're clocked out:
  // then it waits until the next day (when they clock in, or 9 AM their time if they don't).
  const people = await all(env, 'SELECT * FROM hub_people WHERE email IS NOT NULL');
  if (!people.length) return;
  const z = await zones(env);
  const onClock = new Set((await all(env, 'SELECT user_id FROM hub_punches WHERE clock_out IS NULL')).map(r => r.user_id));
  const chans = await all(env, "SELECT * FROM hub_channels WHERE archived = 0 AND kind IN ('dm','group')");
  const cutoff = new Date(when.getTime() - NUDGE_AFTER_MS).toISOString();
  for (const p of people) {
    const tz = tzOf(z, p.id), today = localYmd(tz, when);
    if (p.last_nudge === today) continue;
    const me = { id: p.id, admin: !!p.admin };
    // Only channels they're actually in (admins aren't nudged about channels they merely can see).
    const mine = chans.filter(c => J(c.members, []).includes(p.id));
    if (!mine.length) continue;
    const reads = {}; (await all(env, 'SELECT channel_id, read_at FROM hub_reads WHERE user_id = ?', p.id)).forEach(r => reads[r.channel_id] = r.read_at);
    let oldest = null; const from = new Set(); let count = 0;
    for (const c of mine) {
      const rows = await all(env, 'SELECT user_name, created_at FROM hub_msgs WHERE channel_id = ? AND user_id != ? AND unsent_at IS NULL AND created_at > ? AND created_at > ? ORDER BY created_at ASC LIMIT 50', c.id, p.id, reads[c.id] || '1970', new Date(when.getTime() - 7 * 864e5).toISOString());
      for (const r of rows) { count++; from.add(r.user_name); if (!oldest || r.created_at < oldest) oldest = r.created_at; }
    }
    if (!oldest || oldest > cutoff) continue;
    const clockedIn = onClock.has(p.id);
    const nextDay = localYmd(tz, new Date(oldest)) < today && localHour(tz, when) >= 9;
    if (!clockedIn && !nextDay) continue;
    await run(env, 'UPDATE hub_people SET last_nudge = ? WHERE id = ?', today, p.id);
    const names = [...from].slice(0, 3).join(', ') + (from.size > 3 ? ' and others' : '');
    await mailTo(env, [p], `You have ${count} unread message${count === 1 ? '' : 's'} in the TORQ portal`,
      `Hi {{first_name}},\n\nYou have ${count} unread message${count === 1 ? '' : 's'} in the Team Hub from ${names}.\n\n[Open Messages](${env.PORTAL_URL || 'https://portal.torqevents.com'}/hub#/messages)\n\nFor privacy, messages stay in the portal and aren't included in this email.\n\nBest regards,\nThe TorqEvents Team`, 'chat-nudge:' + p.id, null);
  }
}
