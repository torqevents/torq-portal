// Team Hub trainings. The videos live in the Team Hub page; this keeps who has which training and who finished.
// Trainings aren't tied to teams: admins assign any training to anyone. New team members get the Getting started ones.
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';

// id → [name, minutes, index of the right quiz answer]. Keep in step with TRAININGS in public/hub.html.
export const LIB = {
  welcome: ['Welcome to TORQ', 3, 1], hubuse: ['Using the Team Hub', 2, 0], checkin: ['Show-day check-in', 4, 1], parking: ['Parking show cars', 3, 1],
  sales: ['Selling sponsorships', 4, 1], onboard: ['Signing up a new sponsor', 4, 0], shoot: ['Shooting a TORQ show', 3, 1], posting: ['Posting and tagging', 2, 0],
  volbasics: ['Volunteer basics', 2, 1], leading: ['Running show day', 4, 0],
  email: ['Sending emails from the Email Center', 4, 0], emailleads: ['Emailing your sponsor leads', 3, 0],
};
const STARTER = ['welcome', 'hubuse'];
const now = () => new Date().toISOString();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const portal = env => (env.PORTAL_URL || 'https://portal.torqevents.com').replace(/\/$/, '');

// The Getting started trainings, plus the ones that fit their role. Called when a new team login is made.
export async function assignStarter(env, userId, name, role) {
  const r = String(role || '').toLowerCase();
  const ids = [...STARTER, ...(/sponsor/.test(r) ? ['sales', 'onboard', 'email', 'emailleads'] : []), ...(/volunteer|teamtorq/.test(r) ? ['volbasics', 'checkin', 'parking'] : []), ...(/media|photo|video/.test(r) ? ['shoot', 'posting'] : [])];
  const T = now();
  await env.DB.batch(ids.map(id => env.DB.prepare('INSERT OR IGNORE INTO hub_training (user_id, training_id, user_name, assigned_by, assigned_by_name, assigned_at) VALUES (?, ?, ?, ?, ?, ?)').bind(userId, id, name || '', 'auto', 'Automatic', T)));
  return ids;
}

async function roster(env, me) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?select=id,name,email,role,is_super&order=name`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` } });
  return r.ok ? (await r.json()).map(x => ({ id: x.id, name: x.name || x.email, email: x.email, admin: x.role === 'admin' || !!x.is_super })) : [];
}

export async function route(ctx, path) {
  const { request, env } = ctx;
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const method = request.method, body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    if (path === 'boot') {
      const mine = await all(env, 'SELECT training_id, due, assigned_at, assigned_by_name, done_at FROM hub_training WHERE user_id = ?', me.id);
      const out = { me: { id: me.id, name: me.name, admin: me.admin }, mine };
      if (me.admin) { out.team = (await roster(env, me)); out.assigned = await all(env, 'SELECT user_id, training_id, due, done_at FROM hub_training'); }
      return json(out);
    }
    // Admins: set exactly which trainings one person has. Finished ones stay on their record.
    if (path === 'assign' && method === 'POST') {
      if (!me.admin) return json({ error: 'Only admins can assign trainings.' }, 403);
      const uid = String(body.user_id || '').slice(0, 60), ids = [...new Set((body.ids || []).filter(id => LIB[id]))];
      const person = (await roster(env, me)).find(p => p.id === uid);
      if (!person) return json({ error: 'That person isn’t on the team.' }, 400);
      const due = /^\d{4}-\d{2}-\d{2}$/.test(body.due || '') ? body.due : null;
      const had = new Set((await all(env, 'SELECT training_id FROM hub_training WHERE user_id = ?', uid)).map(r => r.training_id));
      const T = now(), added = ids.filter(id => !had.has(id));
      const stmts = [env.DB.prepare(`DELETE FROM hub_training WHERE user_id = ? AND done_at IS NULL${ids.length ? ` AND training_id NOT IN (${ids.map(() => '?').join(',')})` : ''}`).bind(uid, ...ids)];
      ids.forEach(id => stmts.push(env.DB.prepare('INSERT INTO hub_training (user_id, training_id, user_name, assigned_by, assigned_by_name, assigned_at, due) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, training_id) DO UPDATE SET due = excluded.due').bind(uid, id, person.name, me.id, me.name, T, due)));
      await env.DB.batch(stmts);
      let emailed = false;
      if (added.length && person.email && body.email !== false) {
        try {
          const m = await buildMessage(env, { to: person.email, subject: added.length === 1 ? `New training: ${LIB[added[0]][0]}` : `${added.length} new trainings for you`, data: { name: person.name },
            body: `Hi {{first_name}},\n\n${me.name.split(' ')[0]} assigned you ${added.length === 1 ? 'a training' : 'some trainings'} in the Team Hub:\n\n${added.map(id => `- **${LIB[id][0]}** (${LIB[id][1]} min)`).join('\n')}\n\n${due ? `Please finish by **${new Date(due + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}**.\n\n` : ''}Each one is a short narrated video and one quick question.\n\n[Open my trainings](${portal(env)}/hub#/trainings)\n\nThe TorqEvents Team`,
            logoUrl: `${portal(env)}/email/logo.png` });
          const res = await sendBatch(env, [m]);
          await logResults(env, res.map(x => ({ sent_by: me.id, sent_by_email: me.email, to: x.to, subject: m.subject, template: 'training', category: 'Team', record_ref: 'training:' + uid, status: x.ok ? 'sent' : 'failed', resend_id: x.id || null, error: x.error || null })));
          emailed = !!(res[0] && res[0].ok);
        } catch (e) {}
      }
      return json({ ok: true, added: added.length, emailed });
    }
    // Finishing a training: the quick-check answer is checked here, not in the page.
    if (path === 'done' && method === 'POST') {
      const id = String(body.id || ''); if (!LIB[id]) return json({ error: 'Unknown training.' }, 400);
      if (+body.answer !== LIB[id][2]) return json({ ok: false, correct: false });
      const r = await env.DB.prepare('UPDATE hub_training SET done_at = COALESCE(done_at, ?) WHERE user_id = ? AND training_id = ?').bind(now(), me.id, id).run();
      if (!r.meta.changes) await env.DB.prepare('INSERT OR IGNORE INTO hub_training (user_id, training_id, user_name, assigned_by, assigned_by_name, assigned_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(me.id, id, me.name, me.id, 'Self', now(), now()).run();
      return json({ ok: true, correct: true });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: 'Something went wrong. Try again.' }, 500); }
}
