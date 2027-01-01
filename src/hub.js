// TORQ Team Hub API: calendar, tasks, schedules, time off & travel, clock in/out.
// Data lives in Cloudflare D1 (torq-email database). Sign-in is the same Supabase team login as the portal.
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';

const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const ET = 'America/New_York';
const fmtET = (iso, o) => new Date(iso).toLocaleString('en-US', { timeZone: ET, ...o });

async function team(env, me) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?select=*&order=name`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` },
  });
  const rows = r.ok ? await r.json() : [];
  return rows.map(x => ({ id: x.id, name: x.name || x.email, email: x.email, role: x.role, title: x.title || x.job_title || '', admin: x.role === 'admin' || !!x.is_super }));
}

async function mail(env, request, to, subject, body, ref, me) {
  if (!env.RESEND_API_KEY || !to.length) return;
  const logoUrl = `${new URL(request.url).origin}/email/logo.png`;
  const msgs = [];
  for (const t of to) msgs.push(await buildMessage(env, { to: t.email, subject, body, data: { name: t.name }, logoUrl }));
  const res = await sendBatch(env, msgs);
  await logResults(env, res.map((x, i) => ({ sent_by: me.id, sent_by_email: me.email, to: x.to, subject: msgs[i].subject, template: 'hub', category: 'Team Hub', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error })));
}

const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const first = async (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();

// Clock-in is allowed from the US, or from a country with an approved travel notice covering today.
async function travelAllows(env, me, country) {
  if (!country || country === 'US') return true;
  const today = new Date().toISOString().slice(0, 10);
  const row = await first(env, "SELECT id FROM hub_timeoff WHERE user_id = ? AND kind = 'travel' AND status = 'approved' AND upper(country) = upper(?) AND starts_on <= ? AND ends_on >= ?", me.id, country, today, today);
  return !!row;
}

export async function onRequest(ctx) {
  const { request, env, params } = ctx;
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const path = (params.path || []).join('/');
  const method = request.method;
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  const url = new URL(request.url);
  const adminOnly = () => json({ error: 'Only admins can do that.' }, 403);

  try {
    // ── Boot: who am I, the team, and my open clock-in ──
    if (path === 'boot') {
      const open = await first(env, 'SELECT * FROM hub_punches WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1', me.id);
      const cf = request.cf || {};
      const roster = await team(env, me);
      // The team directory is for admins. Everyone else only finds teammates by searching in Messages.
      return json({ me: { id: me.id, name: me.name, email: me.email, role: me.role, admin: me.admin, super: !!me.super }, team: me.admin ? roster : roster.filter(p => p.id === me.id), open, here: { country: cf.country || null, city: cf.city || null, timezone: cf.timezone || null } });
    }

    // ── Everything shown on screen for a date range ──
    if (path === 'data') {
      const from = url.searchParams.get('from') || new Date(Date.now() - 45 * 864e5).toISOString();
      const to = url.searchParams.get('to') || new Date(Date.now() + 75 * 864e5).toISOString();
      const [tasks, events, shifts, timeoff, punches] = await Promise.all([
        all(env, "SELECT * FROM hub_tasks WHERE status != 'archived' ORDER BY COALESCE(due_at,'9999') ASC"),
        all(env, 'SELECT * FROM hub_events WHERE starts_at < ? AND COALESCE(ends_at, starts_at) >= ? ORDER BY starts_at', to, from),
        me.admin
          ? all(env, 'SELECT * FROM hub_shifts WHERE starts_at < ? AND ends_at >= ? ORDER BY starts_at', to, from)
          : all(env, 'SELECT * FROM hub_shifts WHERE published = 1 AND user_id = ? AND starts_at < ? AND ends_at >= ? ORDER BY starts_at', me.id, to, from),
        all(env, "SELECT * FROM hub_timeoff WHERE status != 'cancelled' AND (user_id = ? OR ?) AND ends_on >= ? ORDER BY starts_on", me.id, me.admin ? 1 : 0, from.slice(0, 10)),
        me.admin
          ? all(env, 'SELECT * FROM hub_punches WHERE clock_in < ? AND COALESCE(clock_out, ?) >= ? ORDER BY clock_in DESC', to, now(), from)
          : all(env, 'SELECT * FROM hub_punches WHERE user_id = ? AND clock_in < ? AND COALESCE(clock_out, ?) >= ? ORDER BY clock_in DESC', me.id, to, now(), from),
      ]);
      return json({ tasks, events, shifts, timeoff, punches });
    }

    // ── Tasks ──
    if (path === 'tasks' && method === 'POST') {
      const t = body;
      if (!String(t.title || '').trim()) return json({ error: 'Give the task a title.' }, 400);
      const tm = await team(env, me);
      const who = tm.find(x => x.id === t.assignee_id);
      if (t.id) {
        const old = await first(env, 'SELECT * FROM hub_tasks WHERE id = ?', t.id);
        if (!old) return json({ error: 'Task not found.' }, 404);
        await run(env, 'UPDATE hub_tasks SET title=?, notes=?, team=?, assignee_id=?, assignee_name=?, due_at=?, priority=?, status=?, updated_at=? WHERE id=?',
          t.title.trim(), t.notes || '', t.team || '', t.assignee_id || null, who ? who.name : null, t.due_at || null, t.priority || 'normal', t.status || old.status, now(), t.id);
        if (who && who.id !== old.assignee_id && who.id !== me.id) await mail(env, request, [who], `New task: ${t.title.trim()}`, taskMail(t, me), `hub_tasks:${t.id}`, me);
        return json({ ok: true, id: t.id });
      }
      const nid = id();
      await run(env, 'INSERT INTO hub_tasks (id,title,notes,team,assignee_id,assignee_name,created_by,created_by_name,due_at,priority,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        nid, t.title.trim(), t.notes || '', t.team || '', t.assignee_id || null, who ? who.name : null, me.id, me.name, t.due_at || null, t.priority || 'normal', t.status || 'todo');
      if (who && who.id !== me.id) await mail(env, request, [who], `New task: ${t.title.trim()}`, taskMail(t, me), `hub_tasks:${nid}`, me);
      return json({ ok: true, id: nid });
    }
    if (path === 'tasks/status' && method === 'POST') {
      await run(env, 'UPDATE hub_tasks SET status=?, updated_at=? WHERE id=?', body.status, now(), body.id);
      return json({ ok: true });
    }
    if (path === 'tasks' && method === 'DELETE') {
      const t = await first(env, 'SELECT created_by FROM hub_tasks WHERE id = ?', url.searchParams.get('id'));
      if (t && t.created_by !== me.id && !me.admin) return adminOnly();
      await run(env, 'DELETE FROM hub_tasks WHERE id = ?', url.searchParams.get('id'));
      return json({ ok: true });
    }

    // ── Calendar events ──
    if (path === 'events' && method === 'POST') {
      const e = body;
      if (!String(e.title || '').trim() || !e.starts_at) return json({ error: 'Add a title and a start time.' }, 400);
      if (e.id) {
        await run(env, 'UPDATE hub_events SET title=?, starts_at=?, ends_at=?, all_day=?, kind=?, location=?, notes=? WHERE id=?', e.title.trim(), e.starts_at, e.ends_at || null, e.all_day ? 1 : 0, e.kind || 'event', e.location || '', e.notes || '', e.id);
        return json({ ok: true, id: e.id });
      }
      const nid = id();
      await run(env, 'INSERT INTO hub_events (id,title,starts_at,ends_at,all_day,kind,location,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?)', nid, e.title.trim(), e.starts_at, e.ends_at || null, e.all_day ? 1 : 0, e.kind || 'event', e.location || '', e.notes || '', me.id);
      return json({ ok: true, id: nid });
    }
    if (path === 'events' && method === 'DELETE') {
      await run(env, 'DELETE FROM hub_events WHERE id = ?', url.searchParams.get('id'));
      return json({ ok: true });
    }

    // ── Schedules (admins build, everyone sees published shifts) ──
    if (path === 'shifts' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const s = body;
      if (!s.user_id || !s.starts_at || !s.ends_at) return json({ error: 'Pick a person and a time.' }, 400);
      if (new Date(s.ends_at) <= new Date(s.starts_at)) return json({ error: 'The shift has to end after it starts.' }, 400);
      const who = (await team(env, me)).find(x => x.id === s.user_id);
      if (s.id) {
        await run(env, 'UPDATE hub_shifts SET user_id=?, user_name=?, starts_at=?, ends_at=?, label=?, published=0 WHERE id=?', s.user_id, who ? who.name : '', s.starts_at, s.ends_at, s.label || '', s.id);
        return json({ ok: true, id: s.id });
      }
      const nid = id();
      await run(env, 'INSERT INTO hub_shifts (id,user_id,user_name,starts_at,ends_at,label,published,created_by) VALUES (?,?,?,?,?,?,0,?)', nid, s.user_id, who ? who.name : '', s.starts_at, s.ends_at, s.label || '', me.id);
      return json({ ok: true, id: nid });
    }
    if (path === 'shifts' && method === 'DELETE') {
      if (!me.admin) return adminOnly();
      await run(env, 'DELETE FROM hub_shifts WHERE id = ?', url.searchParams.get('id'));
      return json({ ok: true });
    }
    if (path === 'shifts/publish' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const drafts = await all(env, 'SELECT * FROM hub_shifts WHERE published = 0 AND starts_at >= ? AND starts_at < ? ORDER BY starts_at', body.from, body.to);
      if (!drafts.length) return json({ ok: true, published: 0 });
      await env.DB.batch(drafts.map(d => env.DB.prepare('UPDATE hub_shifts SET published = 1 WHERE id = ?').bind(d.id)));
      if (body.email !== false) {
        const tm = await team(env, me);
        const byUser = {};
        drafts.forEach(d => (byUser[d.user_id] = byUser[d.user_id] || []).push(d));
        for (const [uid, list] of Object.entries(byUser)) {
          const who = tm.find(x => x.id === uid); if (!who || !who.email) continue;
          const lines = list.map(d => `- **${fmtET(d.starts_at, { weekday: 'short', month: 'short', day: 'numeric' })}:** ${fmtET(d.starts_at, { hour: 'numeric', minute: '2-digit' })} – ${fmtET(d.ends_at, { hour: 'numeric', minute: '2-digit' })} ET${d.label ? ` · ${d.label}` : ''}`).join('\n');
          await mail(env, request, [who], 'Your TorqEvents schedule', `Hi {{first_name}},\n\nYour schedule has been posted. All times are Atlanta time (ET).\n\n## Your Shifts\n${lines}\n\n[Open the Team Hub](${env.PORTAL_URL}/hub)\n\nIf something doesn't work for you, request time off in the Team Hub or reply to this email.\n\nBest regards,\n**The TorqEvents Team**`, `hub_shifts:${body.from}`, me);
        }
      }
      return json({ ok: true, published: drafts.length });
    }
    if (path === 'shifts/copy' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const src = await all(env, 'SELECT * FROM hub_shifts WHERE starts_at >= ? AND starts_at < ?', body.from_prev, body.from);
      const wk = 7 * 864e5;
      await env.DB.batch(src.map(s => env.DB.prepare('INSERT INTO hub_shifts (id,user_id,user_name,starts_at,ends_at,label,published,created_by) VALUES (?,?,?,?,?,?,0,?)')
        .bind(id(), s.user_id, s.user_name, new Date(+new Date(s.starts_at) + wk).toISOString(), new Date(+new Date(s.ends_at) + wk).toISOString(), s.label, me.id)));
      return json({ ok: true, copied: src.length });
    }

    // ── Time off & travel ──
    if (path === 'timeoff' && method === 'POST') {
      const t = body;
      if (!['time_off', 'travel'].includes(t.kind) || !t.starts_on || !t.ends_on) return json({ error: 'Pick the type and dates.' }, 400);
      if (t.ends_on < t.starts_on) return json({ error: 'The end date is before the start date.' }, 400);
      if (t.kind === 'travel' && !t.country) return json({ error: 'Pick the country you are traveling to.' }, 400);
      const nid = id();
      await run(env, 'INSERT INTO hub_timeoff (id,user_id,user_name,kind,starts_on,ends_on,country,timezone,working,reason,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        nid, me.id, me.name, t.kind, t.starts_on, t.ends_on, (t.country || '').toUpperCase(), t.timezone || '', t.working ? 1 : 0, t.reason || '', me.admin && t.auto_approve ? 'approved' : 'pending');
      if (env.TEAM_ALERT_TO && !(me.admin && t.auto_approve)) {
        await mail(env, request, [{ email: env.TEAM_ALERT_TO, name: 'Team' }], `${t.kind === 'travel' ? 'Travel notice' : 'Time-off request'}: ${me.name}`,
          `## ${t.kind === 'travel' ? 'Travel notice' : 'Time-off request'}\n- **Who:** ${me.name}\n- **Dates:** ${t.starts_on} to ${t.ends_on}\n${t.country ? `- **Country:** ${t.country}\n` : ''}${t.reason ? `- **Note:** ${t.reason}\n` : ''}\n[Review in the Team Hub](${env.PORTAL_URL}/hub#/timeoff)`, `hub_timeoff:${nid}`, me);
      }
      return json({ ok: true, id: nid });
    }
    if (path === 'timeoff/decide' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const t = await first(env, 'SELECT * FROM hub_timeoff WHERE id = ?', body.id);
      if (!t) return json({ error: 'Request not found.' }, 404);
      await run(env, 'UPDATE hub_timeoff SET status=?, decided_by=? WHERE id=?', body.status, me.name, body.id);
      const who = (await team(env, me)).find(x => x.id === t.user_id);
      if (who && who.email && ['approved', 'denied'].includes(body.status)) {
        const what = t.kind === 'travel' ? 'travel notice' : 'time-off request';
        await mail(env, request, [who], `Your ${what} was ${body.status}`, `Hi {{first_name}},\n\nYour ${what} for **${t.starts_on} to ${t.ends_on}**${t.country ? ` (${t.country})` : ''} was **${body.status}**${body.note ? `.\n\n${body.note}` : '.'}\n\n[Open the Team Hub](${env.PORTAL_URL}/hub#/timeoff)\n\nBest regards,\n**The TorqEvents Team**`, `hub_timeoff:${t.id}`, me);
      }
      return json({ ok: true });
    }
    if (path === 'timeoff/cancel' && method === 'POST') {
      const t = await first(env, 'SELECT user_id FROM hub_timeoff WHERE id = ?', body.id);
      if (!t || (t.user_id !== me.id && !me.admin)) return adminOnly();
      await run(env, "UPDATE hub_timeoff SET status='cancelled' WHERE id=?", body.id);
      return json({ ok: true });
    }

    // ── Clock in / out ──
    if (path === 'clock' && method === 'POST') {
      const cf = request.cf || {};
      const open = await first(env, 'SELECT * FROM hub_punches WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1', me.id);
      if (body.action === 'in') {
        if (open) return json({ error: 'You are already clocked in.' }, 400);
        if (!(await travelAllows(env, me, cf.country))) return json({ error: `You're connecting from ${cf.country}. Clock in works from the US, or from a country with an approved travel notice. Submit one under Time off & travel.` }, 403);
        const nid = id();
        await run(env, 'INSERT INTO hub_punches (id,user_id,user_name,clock_in,country,city,timezone,note) VALUES (?,?,?,?,?,?,?,?)', nid, me.id, me.name, now(), cf.country || null, cf.city || null, cf.timezone || null, body.note || '');
        return json({ ok: true, id: nid });
      }
      if (body.action === 'out') {
        if (!open) return json({ error: 'You are not clocked in.' }, 400);
        await run(env, 'UPDATE hub_punches SET clock_out = ?, note = COALESCE(NULLIF(?, \'\'), note) WHERE id = ?', now(), body.note || '', open.id);
        return json({ ok: true });
      }
      return json({ error: 'Unknown action' }, 400);
    }
    if (path === 'punches' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const p = body;
      if (p.id) {
        await run(env, 'UPDATE hub_punches SET clock_in=?, clock_out=?, note=?, edited_by=?, approved=0 WHERE id=?', p.clock_in, p.clock_out || null, p.note || '', me.name, p.id);
      } else {
        const who = (await team(env, me)).find(x => x.id === p.user_id);
        await run(env, 'INSERT INTO hub_punches (id,user_id,user_name,clock_in,clock_out,note,edited_by) VALUES (?,?,?,?,?,?,?)', id(), p.user_id, who ? who.name : '', p.clock_in, p.clock_out || null, p.note || 'Added by admin', me.name);
      }
      return json({ ok: true });
    }
    if (path === 'punches' && method === 'DELETE') {
      if (!me.admin) return adminOnly();
      await run(env, 'DELETE FROM hub_punches WHERE id = ?', url.searchParams.get('id'));
      return json({ ok: true });
    }
    if (path === 'punches/approve' && method === 'POST') {
      if (!me.admin) return adminOnly();
      const r = await run(env, 'UPDATE hub_punches SET approved = 1 WHERE clock_in >= ? AND clock_in < ? AND clock_out IS NOT NULL', body.from, body.to);
      return json({ ok: true, approved: r.meta.changes });
    }

    return json({ error: 'Not found' }, 404);
  } catch (e) {
    return json({ error: 'Something went wrong on our side. Try again.', detail: String(e.message || e) }, 500);
  }
}

function taskMail(t, me) {
  return `Hi {{first_name}},\n\n**${me.name}** assigned you a task in the TorqEvents Team Hub.\n\n## ${t.title.trim()}\n${t.notes ? t.notes + '\n' : ''}${t.due_at ? `- **Due:** ${fmtET(t.due_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET\n` : ''}${t.team ? `- **Team:** ${t.team}\n` : ''}\n[Open your tasks](https://portal.torqevents.com/hub#/tasks)\n\nBest regards,\n**The TorqEvents Team**`;
}
