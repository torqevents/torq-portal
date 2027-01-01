// Company money: how much TorqEvents has brought in. Only Wali (the super admin) sees this,
// plus anyone Wali switches it on for. Other admins can't see it or give it to themselves.
//
//   GET  /api/money/me                → { access, super }            (for showing the Money tile)
//   GET  /api/money/summary?year=2027 → totals, by month, by seller, still owed
//   GET  /api/money/access            → who has access (super admin only)
//   POST /api/money/access {user_id, on} (super admin only)
//
// Money counted: ticket orders that are paid (refunds taken out) + sponsor invoice payments that came in
// (online through Stripe, or marked paid another way by an admin). Amounts are before Stripe's fees.
import { json, requireTeam, moneyAccess } from './lib/server.js';
import { roster } from './sales.js';

const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const first = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).first();
// Eastern time month key, e.g. 2027-01
const ET = "substr(datetime(%s, '-5 hours'), 1, 7)";

export async function route(ctx, path) {
  const { request, env } = ctx;
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const ok = await moneyAccess(env, me);
  if (path === 'me') return json({ access: ok, super: !!me.super });
  try {
    if (path === 'access') {
      if (!me.super) return json({ error: 'Only Wali can choose who sees the company’s money.' }, 403);
      if (request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const team = await roster(env, me);
        const p = team.find(x => x.id === String(b.user_id || ''));
        if (!p) return json({ error: 'That person isn’t on the team.' }, 404);
        if (p.super) return json({ error: 'You always have access.' }, 400);
        if (b.on) await env.DB.prepare('INSERT OR REPLACE INTO money_access (user_id, name, granted_by, granted_at) VALUES (?, ?, ?, ?)').bind(p.id, p.name, me.name, new Date().toISOString()).run();
        else await env.DB.prepare('DELETE FROM money_access WHERE user_id = ?').bind(p.id).run();
      }
      const rows = await all(env, 'SELECT user_id, name, granted_at FROM money_access ORDER BY name');
      return json({ people: rows });
    }
    if (!ok) return json({ error: 'Only Wali can see the company’s money. Ask him if you need access.' }, 403);
    if (path === 'summary') {
      const url = new URL(request.url);
      const y = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : '';
      const inYear = col => y ? `AND substr(datetime(${col}, '-5 hours'), 1, 4) = '${y}'` : '';
      const tix = await first(env, `SELECT COUNT(*) AS orders, COALESCE(SUM(qty), 0) AS tickets, COALESCE(SUM(total_cents), 0) AS cents FROM tix_orders WHERE status = 'paid' AND demo = 0 ${inYear('paid_at')}`);
      const refunds = await first(env, `SELECT COUNT(*) AS n, COALESCE(SUM(total_cents), 0) AS cents FROM tix_orders WHERE status = 'refunded' AND demo = 0 ${inYear('paid_at')}`);
      const spon = await first(env, `SELECT COUNT(*) AS payments, COUNT(DISTINCT COALESCE(NULLIF(i.account_id, ''), i.business)) AS sponsors, COALESCE(SUM(p.amount_cents), 0) AS cents, COALESCE(SUM(CASE WHEN p.method = 'stripe' THEN p.amount_cents END), 0) AS online FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id WHERE p.status = 'paid' AND i.status != 'void' ${inYear('p.paid_at')}`);
      const owed = await first(env, `SELECT COALESCE(SUM(p.amount_cents), 0) AS cents, COUNT(DISTINCT i.id) AS invoices, COALESCE(SUM(CASE WHEN p.due IS NOT NULL AND p.due < date('now', '-5 hours') THEN p.amount_cents END), 0) AS late FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id WHERE p.status != 'paid' AND i.status = 'open'`);
      const mt = await all(env, `SELECT ${ET.replace('%s', 'paid_at')} AS m, SUM(total_cents) AS cents FROM tix_orders WHERE status = 'paid' AND demo = 0 ${inYear('paid_at')} GROUP BY m`);
      const ms = await all(env, `SELECT ${ET.replace('%s', 'p.paid_at')} AS m, SUM(p.amount_cents) AS cents FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id WHERE p.status = 'paid' AND i.status != 'void' ${inYear('p.paid_at')} GROUP BY m`);
      const months = [...new Set([...mt, ...ms].map(r => r.m))].sort().map(m => ({ m, tickets: (mt.find(r => r.m === m) || {}).cents || 0, sponsors: (ms.find(r => r.m === m) || {}).cents || 0 }));
      const sellers = await all(env, `SELECT COALESCE(i.sold_by_name, 'No seller') AS name, SUM(p.amount_cents) AS cents, COUNT(DISTINCT i.id) AS deals FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id WHERE p.status = 'paid' AND i.status != 'void' ${inYear('p.paid_at')} GROUP BY i.sold_by ORDER BY cents DESC`);
      const sponsors = await all(env, `SELECT COALESCE(a.name, i.business) AS name, SUM(p.amount_cents) AS cents FROM biz_invoice_payments p JOIN biz_invoices i ON i.id = p.invoice_id LEFT JOIN biz_accounts a ON a.id = i.account_id WHERE p.status = 'paid' AND i.status != 'void' ${inYear('p.paid_at')} GROUP BY COALESCE(NULLIF(i.account_id, ''), i.business) ORDER BY cents DESC LIMIT 12`);
      const events = await all(env, `SELECT e.name, COUNT(*) AS orders, SUM(o.qty) AS tickets, SUM(o.total_cents) AS cents FROM tix_orders o LEFT JOIN tix_events e ON e.id = o.event_id WHERE o.status = 'paid' AND o.demo = 0 ${inYear('o.paid_at')} GROUP BY o.event_id ORDER BY cents DESC LIMIT 12`);
      const yrs = await all(env, "SELECT DISTINCT substr(datetime(paid_at, '-5 hours'), 1, 4) AS y FROM tix_orders WHERE status IN ('paid','refunded') AND demo = 0 AND paid_at IS NOT NULL UNION SELECT DISTINCT substr(datetime(paid_at, '-5 hours'), 1, 4) FROM biz_invoice_payments WHERE status = 'paid' AND paid_at IS NOT NULL");
      return json({ year: y || null, years: yrs.map(r => r.y).filter(Boolean).sort().reverse(), total_cents: tix.cents + spon.cents, tickets: tix, refunds, sponsors_in: spon, owed, months, sellers, top_sponsors: sponsors, events, super: !!me.super });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: 'Something went wrong: ' + e.message }, 500); }
}
