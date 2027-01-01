// Team Hub "Sponsor sales": tools for the Sponsorship Account Manager role.
// Track every prospect (not contacted → contacted → follow up → interested → onboarded), log each call,
// set the next follow-up, upload prospect lists, and open the pricing PDF. No emailing from here.
//
// Access: only people with "Sponsor sales tracker" switched on in Team & permissions (or the super admin).
// Admin role alone isn't enough, so access is always given person by person (or by group).
import { json, requireTeam } from './lib/server.js';
import PRICING_PDF from './files/torq-sponsorship-package.pdf';

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const first = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
export const PERM = 'sales.leads';
const STATUSES = ['new', 'contacted', 'follow_up', 'interested', 'onboarded', 'not_interested'];
const KINDS = ['call', 'voicemail', 'text', 'instagram', 'in_person', 'note'];
const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/\b(llc|inc|co|company)\b/g, '').replace(/[^a-z0-9]/g, '');

async function sb(env, token, path) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` } });
  return r.ok ? r.json() : [];
}
// Who has the switch on: their own setting wins, otherwise their group's. The super admin always has it.
export async function roster(env, me) {
  const [people, groups] = await Promise.all([sb(env, me.token, 'team_profiles?select=*&order=name'), sb(env, me.token, 'team_groups?select=id,perms')]);
  const gp = Object.fromEntries(groups.map(g => [g.id, g.perms || {}]));
  return people.map(p => {
    const own = (p.perms || {})[PERM], grp = (gp[p.group_id] || {})[PERM];
    return { id: p.id, name: p.name || p.email, email: p.email, super: !!p.is_super, access: !!p.is_super || own === true || (own == null && grp === true) };
  });
}

// A seller's own sales. Only money their customer actually paid counts; nobody can type it in.
// "Waiting" is what's still due on their open invoices (shown, but not counted).
export async function soldBy(env, id) {
  const r = await first(env, "SELECT COALESCE(SUM(CASE WHEN p.status = 'paid' THEN p.amount_cents END), 0) AS collected, COALESCE(SUM(CASE WHEN p.status != 'paid' AND i.status = 'open' THEN p.amount_cents END), 0) AS waiting, COUNT(DISTINCT CASE WHEN p.status = 'paid' THEN i.id END) AS deals FROM biz_invoices i JOIN biz_invoice_payments p ON p.invoice_id = i.id WHERE i.sold_by = ? AND i.status != 'void'", id).catch(() => null);
  const recent = await all(env, "SELECT i.number, i.title, COALESCE(a.name, i.business) AS business, p.amount_cents, p.paid_at FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id LEFT JOIN biz_accounts a ON a.id = i.account_id WHERE i.sold_by = ? AND p.status = 'paid' AND i.status != 'void' ORDER BY p.paid_at DESC LIMIT 5", id).catch(() => []);
  return { collected: r ? r.collected : 0, waiting: r ? r.waiting : 0, deals: r ? r.deals : 0, recent };
}

export async function route(ctx, path) {
  const { request, env } = ctx;
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const team = await roster(env, me);
  const self = team.find(p => p.id === me.id);
  if (!self || !self.access) return json({ error: 'You don’t have access to Sponsor sales. Ask Wali to switch it on for you in Team & permissions.', no_access: true }, 403);
  const boss = self.super; // the super admin can delete leads and replace the pricing PDF
  const url = new URL(request.url), method = request.method;
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  const T = now();
  const sellers = team.filter(p => p.access).map(p => ({ id: p.id, name: p.name }));
  const ownerName = id => (sellers.find(s => s.id === id) || {}).name || null;
  try {
    if (path === 'boot') {
      const f = await first(env, "SELECT uploaded_at, uploaded_by FROM sales_files WHERE name = 'pricing'");
      return json({ my_sales: await soldBy(env, me.id), me: { id: me.id, name: me.name, boss, can_assign: boss || !!me.admin }, sellers: (boss || me.admin) ? sellers : sellers.filter(x => x.id === me.id), statuses: STATUSES, kinds: KINDS, pricing: f ? { updated: f.uploaded_at, by: f.uploaded_by } : { updated: null } });
    }
    // Team members only see the leads an admin gave them (or ones they added themselves). Admins see everything.
    const seesAll = boss || !!me.admin;
    const mayTouch = l => seesAll || l.owner_id === me.id;
    if (path === 'leads') {
      const rows = await all(env, `SELECT * FROM sales_leads WHERE archived = 0 ${seesAll ? '' : 'AND owner_id = ?'} ORDER BY CASE status WHEN \'onboarded\' THEN 2 WHEN \'not_interested\' THEN 3 ELSE 1 END, COALESCE(next_date, '9999'), updated_at DESC LIMIT 2000`, ...(seesAll ? [] : [me.id]));
      return json({ leads: rows });
    }
    if (path === 'lead' && method === 'GET') {
      const l = await first(env, 'SELECT * FROM sales_leads WHERE id = ?', url.searchParams.get('id') || '');
      if (!l || !mayTouch(l)) return json({ error: 'Lead not found.' }, 404);
      const act = await all(env, 'SELECT * FROM sales_activity WHERE lead_id = ? ORDER BY id DESC LIMIT 200', l.id);
      return json({ lead: l, activity: act });
    }
    // Add or edit a lead
    if (path === 'lead' && method === 'POST') {
      const v = {
        business: str(body.business, 120), category: str(body.category, 60), city: str(body.city, 80), phone: str(body.phone, 40), email: str(body.email, 160).toLowerCase(),
        instagram: str(body.instagram, 80), website: str(body.website, 200), contact_name: str(body.contact_name, 100), package: str(body.package, 30),
        status: STATUSES.includes(body.status) ? body.status : 'new', owner_id: str(body.owner_id, 60) || null, next_step: str(body.next_step, 200), next_date: str(body.next_date, 10) || null, notes: str(body.notes, 4000),
      };
      if (!v.business) return json({ error: 'Add the business name.' }, 400);
      if (!seesAll && !body.id) v.owner_id = me.id; // a lead a team member adds is theirs
      if (v.owner_id && !sellers.some(s => s.id === v.owner_id)) return json({ error: 'That person doesn’t have Sponsor sales access.' }, 400);
      if (body.id) {
        const old = await first(env, 'SELECT * FROM sales_leads WHERE id = ?', str(body.id, 60));
        if (!old || !mayTouch(old)) return json({ error: 'Lead not found.' }, 404);
        if (!seesAll && v.owner_id !== me.id) return json({ error: 'Only admins can move leads to someone else.' }, 403);
        await run(env, 'UPDATE sales_leads SET business=?, category=?, city=?, phone=?, email=?, instagram=?, website=?, contact_name=?, package=?, status=?, owner_id=?, owner_name=?, next_step=?, next_date=?, notes=?, updated_at=? WHERE id=?',
          v.business, v.category, v.city, v.phone, v.email, v.instagram, v.website, v.contact_name, v.package, v.status, v.owner_id, ownerName(v.owner_id), v.next_step, v.next_date, v.notes, T, old.id);
        const ch = [];
        if (old.status !== v.status) ch.push(`Status: ${label(old.status)} → ${label(v.status)}`);
        if ((old.owner_id || '') !== (v.owner_id || '')) ch.push(`Owner: ${old.owner_name || 'nobody'} → ${ownerName(v.owner_id) || 'nobody'}`);
        if (ch.length) await run(env, "INSERT INTO sales_activity (lead_id, at, user_id, user_name, kind, note) VALUES (?, ?, ?, ?, 'change', ?)", old.id, T, me.id, me.name, ch.join(' · '));
        return json({ id: old.id });
      }
      const dup = (await all(env, 'SELECT id, business, phone FROM sales_leads WHERE archived = 0')).find(x => norm(x.business) === norm(v.business) || (v.phone && norm(x.phone) && norm(x.phone) === norm(v.phone)));
      if (dup && !body.force) return json({ error: `${dup.business} is already in the tracker.`, duplicate: seesAll ? dup.id : null }, 409);
      const id = uid();
      await run(env, 'INSERT INTO sales_leads (id, business, category, city, phone, email, instagram, website, contact_name, package, status, owner_id, owner_name, next_step, next_date, notes, source, created_by, created_by_name, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id, v.business, v.category, v.city, v.phone, v.email, v.instagram, v.website, v.contact_name, v.package, v.status, v.owner_id, ownerName(v.owner_id), v.next_step, v.next_date, v.notes, 'Added by hand', me.id, me.name, T, T);
      await run(env, "INSERT INTO sales_activity (lead_id, at, user_id, user_name, kind, note) VALUES (?, ?, ?, ?, 'change', 'Added the lead')", id, T, me.id, me.name);
      return json({ id });
    }
    // Log a call / text / visit, with what happened and the next follow-up.
    if (path === 'log' && method === 'POST') {
      const l = await first(env, 'SELECT * FROM sales_leads WHERE id = ?', str(body.id, 60));
      if (!l || !mayTouch(l)) return json({ error: 'Lead not found.' }, 404);
      const kind = KINDS.includes(body.kind) ? body.kind : 'note';
      const status = STATUSES.includes(body.status) ? body.status : (l.status === 'new' && kind !== 'note' ? 'contacted' : l.status);
      await run(env, 'INSERT INTO sales_activity (lead_id, at, user_id, user_name, kind, outcome, note) VALUES (?, ?, ?, ?, ?, ?, ?)', l.id, T, me.id, me.name, kind, str(body.outcome, 60), str(body.note, 2000));
      await run(env, 'UPDATE sales_leads SET status = ?, last_contact_at = CASE WHEN ? != \'note\' THEN ? ELSE last_contact_at END, next_date = ?, next_step = ?, owner_id = COALESCE(owner_id, ?), owner_name = COALESCE(owner_name, ?), updated_at = ? WHERE id = ?',
        status, kind, T, str(body.next_date, 10) || null, str(body.next_step, 200) || null, me.id, me.name, T, l.id);
      return json({ ok: true, status });
    }
    // Upload a prospect list (rows parsed in the browser from a CSV or pasted spreadsheet)
    if (path === 'import' && method === 'POST') {
      const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 1000);
      const owners = body.owner === 'split' ? sellers.filter(s => !team.find(t => t.id === s.id && t.super)).map(s => s.id) : body.owner ? [str(body.owner, 60)] : [];
      if (owners.some(o => !sellers.some(s => s.id === o))) return json({ error: 'Pick someone with Sponsor sales access.' }, 400);
      if (!seesAll) return json({ error: 'Only admins can upload lead lists. Ask an admin to assign you leads.' }, 403);
      const existing = await all(env, 'SELECT business, phone FROM sales_leads WHERE archived = 0');
      const seenB = new Set(existing.map(x => norm(x.business))), seenP = new Set(existing.map(x => norm(x.phone)).filter(Boolean));
      const stmts = []; let added = 0, skipped = 0;
      for (const r of rows) {
        const b = str(r.business, 120), ph = str(r.phone, 40);
        if (!b) continue;
        if (seenB.has(norm(b)) || (ph && seenP.has(norm(ph)))) { skipped++; continue; }
        seenB.add(norm(b)); if (ph) seenP.add(norm(ph));
        const own = owners.length ? owners[added % owners.length] : null;
        stmts.push(env.DB.prepare('INSERT INTO sales_leads (id, business, category, city, phone, email, instagram, website, contact_name, status, owner_id, owner_name, notes, source, created_by, created_by_name, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,\'new\',?,?,?,?,?,?,?,?)')
          .bind(uid(), b, str(r.category, 60), str(r.city, 80), ph, str(r.email, 160).toLowerCase(), str(r.instagram, 80), str(r.website, 200), str(r.contact_name, 100), own, ownerName(own), str(r.notes, 1000), 'Uploaded list', me.id, me.name, T, T));
        added++;
      }
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      return json({ added, skipped });
    }
    // Hand out leads: pick several leads and give them to one person, or split them evenly between several people.
    // Admins and Wali only. An empty owners list makes them unassigned.
    if (path === 'assign' && method === 'POST') {
      if (!(boss || me.admin)) return json({ error: 'Only admins can hand out leads.' }, 403);
      const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(x => str(x, 60)).filter(Boolean))].slice(0, 1000);
      const owners = [...new Set((Array.isArray(body.owners) ? body.owners : []).map(x => str(x, 60)).filter(Boolean))];
      if (!ids.length) return json({ error: 'Pick at least one lead.' }, 400);
      if (owners.some(o => !sellers.some(x => x.id === o))) return json({ error: 'Everyone you assign to needs Sponsor sales access.' }, 400);
      // D1 allows at most 100 values per query, so look the leads up in chunks.
      const rows = [];
      for (let i = 0; i < ids.length; i += 90) { const c = ids.slice(i, i + 90); rows.push(...await all(env, `SELECT id, owner_id, owner_name FROM sales_leads WHERE id IN (${c.map(() => '?').join(',')})`, ...c)); }
      // keep_owned: leave any lead that already belongs to someone with that person.
      const order = ids.filter(id => rows.some(r => r.id === id && !(body.keep_owned && r.owner_id))); // keep the order they were picked in
      const stmts = [], counts = {};
      order.forEach((id, i) => {
        const old = rows.find(r => r.id === id), own = owners.length ? owners[i % owners.length] : null;
        counts[own || ''] = (counts[own || ''] || 0) + 1;
        if ((old.owner_id || null) === own) return;
        stmts.push(env.DB.prepare('UPDATE sales_leads SET owner_id = ?, owner_name = ?, updated_at = ? WHERE id = ?').bind(own, ownerName(own), T, id));
        stmts.push(env.DB.prepare("INSERT INTO sales_activity (lead_id, at, user_id, user_name, kind, note) VALUES (?, ?, ?, ?, 'change', ?)").bind(id, T, me.id, me.name, `Owner: ${old.owner_name || 'nobody'} → ${ownerName(own) || 'nobody'}`));
      });
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      return json({ ok: true, moved: stmts.length / 2, kept: ids.length - order.length, counts: Object.entries(counts).map(([id, n]) => ({ id, name: ownerName(id) || 'Unassigned', n })) });
    }
    // Team progress (admins): for each person, how many leads they have at each stage, what's overdue,
    // how many calls/texts/visits they logged in the last 7 days, and when they last worked a lead.
    if (path === 'progress') {
      if (!(boss || me.admin)) return json({ error: 'Only admins can see the whole team’s progress.' }, 403);
      const by = await all(env, "SELECT COALESCE(owner_id, '') AS owner, status, COUNT(*) AS n, SUM(CASE WHEN next_date IS NOT NULL AND next_date <= ? AND status NOT IN ('onboarded','not_interested') THEN 1 ELSE 0 END) AS due, SUM(CASE WHEN last_contact_at IS NULL AND status = 'new' THEN 1 ELSE 0 END) AS untouched FROM sales_leads WHERE archived = 0 GROUP BY owner, status", T.slice(0, 10));
      const week = new Date(Date.now() - 7 * 864e5).toISOString();
      const act = await all(env, "SELECT user_id, COUNT(*) AS n, MAX(at) AS last FROM sales_activity WHERE kind != 'change' AND at > ? GROUP BY user_id", week);
      const last = await all(env, "SELECT user_id, MAX(at) AS last FROM sales_activity WHERE kind != 'change' GROUP BY user_id");
      const sold = await all(env, "SELECT i.sold_by AS id, SUM(CASE WHEN p.status = 'paid' THEN p.amount_cents ELSE 0 END) AS collected, COUNT(DISTINCT CASE WHEN p.status = 'paid' THEN i.id END) AS deals FROM biz_invoices i JOIN biz_invoice_payments p ON p.invoice_id = i.id WHERE i.sold_by IS NOT NULL AND i.status != 'void' GROUP BY i.sold_by");
      return json({ by, week: act, last, sold });
    }
    if (path === 'archive' && method === 'POST') {
      const l = await first(env, 'SELECT id, owner_id FROM sales_leads WHERE id = ?', str(body.id, 60));
      if (!l || !mayTouch(l)) return json({ error: 'Lead not found.' }, 404);
      if (body.delete) {
        if (!boss) return json({ error: 'Only Wali can delete leads. You can archive it instead.' }, 403);
        await run(env, 'DELETE FROM sales_activity WHERE lead_id = ?', l.id); await run(env, 'DELETE FROM sales_leads WHERE id = ?', l.id);
        return json({ ok: true, deleted: true });
      }
      await run(env, 'UPDATE sales_leads SET archived = 1, updated_at = ? WHERE id = ?', T, l.id);
      await run(env, "INSERT INTO sales_activity (lead_id, at, user_id, user_name, kind, note) VALUES (?, ?, ?, ?, 'change', 'Archived')", l.id, T, me.id, me.name);
      return json({ ok: true });
    }
    // The pricing PDF: only for people with access. Wali can replace it with a newer version.
    if (path === 'pricing.pdf') {
      const f = await first(env, "SELECT data FROM sales_files WHERE name = 'pricing'");
      const bytes = f ? Uint8Array.from(atob(f.data), c => c.charCodeAt(0)) : new Uint8Array(PRICING_PDF);
      return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="TORQ-Sponsorship-Package.pdf"', 'cache-control': 'private, no-store' } });
    }
    if (path === 'pricing' && method === 'POST') {
      if (!boss) return json({ error: 'Only Wali can replace the pricing PDF.' }, 403);
      const data = String(body.data || '');
      if (!/^[A-Za-z0-9+/=]+$/.test(data) || data.length > 1900000) return json({ error: 'Upload a PDF up to 1.4 MB.' }, 400);
      await run(env, "INSERT INTO sales_files (name, type, data, uploaded_by, uploaded_at) VALUES ('pricing', 'application/pdf', ?, ?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data, uploaded_by = excluded.uploaded_by, uploaded_at = excluded.uploaded_at", data, me.name, T);
      return json({ ok: true });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: e.message || 'Something went wrong.' }, 500); }
}
const label = s => ({ new: 'Not contacted', contacted: 'Contacted', follow_up: 'Follow up', interested: 'Interested', onboarded: 'Onboarded', not_interested: 'Not interested' })[s] || s;
