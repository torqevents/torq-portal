// Sponsor invoices for TORQ Business Manager, paid online through Stripe.
//
// The team makes an invoice on a sponsor's account (what it's for, the total, one payment or split into 2–4,
// who gets it). The sponsor gets one email with a Pay button. The pay page shows the invoice like a real
// document, with one Pay button that opens Stripe Checkout (card, Apple Pay, Google Pay).
// When Stripe says it's paid, the payment is marked paid, the sponsor gets a receipt, and the team gets one email.
//
// Routes
//   team (signed in, /api/inv/...):   list, create, remind, link, mark, void, view
//     See invoices (invoices.view): list, view.  Send invoices (invoices.send): create, remind, link.
//     Admins only: mark paid another way, cancel, and pick who sold it (it counts toward that seller once the customer pays).
//   sponsor (Business Manager):       mine, mine/open
//   public (private pay link):        public/view, public/pay
//   Stripe webhook:                   stripePaid() is called from tickets.js when metadata.kind = 'invoice'
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';
import { roster } from './sales.js';
import { bizUser } from './business.js';
import { stripe, payMode } from './tickets.js';

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const usd = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const day = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
const dayShort = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const portal = env => env.PORTAL_URL || 'https://portal.torqevents.com';
const payLink = (env, t) => `${portal(env)}/invoice#t=${t}`;
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const first = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).first();
const run = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).run();
const METHODS = { cash: 'Cash', check: 'Check', zelle: 'Zelle', other: 'Other' };

async function mail(env, to, name, subject, body, ref, by) {
  try {
    const m = await buildMessage(env, { to, subject, body, data: { name }, logoUrl: `${portal(env)}/email/logo.png` });
    const res = await sendBatch(env, [m]);
    await logResults(env, res.map(x => ({ sent_by: by ? by.id : null, sent_by_email: by ? by.email : 'system', to: x.to, subject: m.subject, template: 'invoice', category: 'Business Manager', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error }))).catch(() => {});
    return res[0] || { ok: false };
  } catch (e) { return { ok: false, error: e.message }; }
}

// One invoice with its payments and the running totals the pages need.
async function load(env, id) {
  const inv = await first(env, 'SELECT * FROM biz_invoices WHERE id = ?', id);
  if (!inv) return null;
  const pays = await all(env, 'SELECT * FROM biz_invoice_payments WHERE invoice_id = ? ORDER BY seq', id);
  const acc = await first(env, 'SELECT id, name FROM biz_accounts WHERE id = ?', inv.account_id);
  const paid = pays.filter(p => p.status === 'paid').reduce((a, p) => a + p.amount_cents, 0);
  const next = pays.find(p => p.status !== 'paid') || null;
  return { ...inv, business: acc ? acc.name : '', payments: pays, paid_cents: paid, left_cents: inv.total_cents - paid, next };
}
// Sponsors never see who on the team sold it.
const pub = o => { const { sold_by_name, ...rest } = o; return rest; };
const out = v => ({ id: v.id, number: v.number, title: v.title, note: v.note, business: v.business, to_name: v.to_name, to_email: v.to_email, sold_by_name: v.sold_by_name || null, total_cents: v.total_cents, paid_cents: v.paid_cents, left_cents: v.left_cents, status: v.status, created_at: v.created_at, sent_at: v.sent_at, paid_at: v.paid_at, voided_at: v.voided_at,
  payments: v.payments.map(p => ({ id: p.id, seq: p.seq, amount_cents: p.amount_cents, due: p.due, status: p.status, paid_at: p.paid_at, method: p.method })), next: v.next ? { id: v.next.id, seq: v.next.seq, amount_cents: v.next.amount_cents, due: v.next.due } : null });

async function newToken(env, invoiceId) {
  const t = rand(24);
  await run(env, 'INSERT INTO biz_invoice_tokens (token_hash, invoice_id, created_at) VALUES (?, ?, ?)', await sha(t), invoiceId, now());
  return t;
}
async function byToken(env, t) {
  if (!t || !/^[a-f0-9]{48}$/.test(t)) return null;
  const r = await first(env, 'SELECT invoice_id FROM biz_invoice_tokens WHERE token_hash = ?', await sha(t));
  return r ? load(env, r.invoice_id) : null;
}

/* ---------------- emails ---------------- */
// The invoice email: a real invoice card (number, amount due, due date, what it's for, the payment plan) and one Pay button.
function invoiceCard(v) {
  const n = v.payments.length;
  const lines = [`::invoice | ${v.number} | ${v.next ? usd(v.next.amount_cents) : usd(0)} | ${v.next && v.next.due ? 'Due ' + day(v.next.due) : v.status === 'paid' ? 'Paid in full' : 'Due now'} | ${v.business || v.to_name || ''} | ${day(String(v.sent_at || v.created_at || now()).slice(0, 10))}`];
  lines.push(`::iline | ${v.title} | ${usd(v.total_cents)}`);
  if (n > 1) v.payments.forEach(p => lines.push(`::ipay | Payment ${p.seq} of ${n}${p.due ? ' · due ' + dayShort(p.due) : ''} | ${usd(p.amount_cents)} | ${p.status === 'paid' ? 'paid' : v.next && p.id === v.next.id ? 'next' : ''}`));
  lines.push(`::itotal | ${v.paid_cents ? 'Left to pay' : 'Total'} | ${usd(v.left_cents)}`);
  return lines.join('\n');
}
const inviteBody = (v, link) => `Hi {{first_name}},

Here’s your invoice from TorqEvents for **${v.title}**.

${invoiceCard(v)}

[Pay ${usd(v.next ? v.next.amount_cents : v.left_cents)} securely](${link})

Pay by card, Apple Pay or Google Pay through Stripe. It shows as **TORQEVENTS** on your statement, and you’ll get a receipt by email.${v.note ? `\n\n${v.note}` : ''}

Questions? Just reply to this email.

Thank you,
The TorqEvents Team`;

/* ---------------- marking a payment paid ---------------- */
// Marks one payment paid (only once), closes the invoice when everything is paid, and sends the receipt + team note.
async function settle(env, inv, payId, { method, session, pi, by }) {
  const r = await run(env, "UPDATE biz_invoice_payments SET status = 'paid', method = ?, stripe_session = ?, stripe_pi = ?, paid_at = ?, marked_by = ? WHERE id = ? AND invoice_id = ? AND status != 'paid'",
    method, session || null, pi || null, now(), by ? by.name : null, payId, inv.id);
  if (!r.meta || !r.meta.changes) return false; // already paid (Stripe can send the same event twice)
  const v = await load(env, inv.id);
  if (v.left_cents <= 0) await run(env, "UPDATE biz_invoices SET status = 'paid', paid_at = ? WHERE id = ?", now(), inv.id);
  const p = v.payments.find(x => x.id === payId);
  const v2 = await load(env, inv.id);
  if (v2.to_email) await mail(env, v2.to_email, v2.to_name || v2.business, `Receipt: ${usd(p.amount_cents)} paid to TorqEvents`, `Hi {{first_name}},

Thank you! We received your payment of **${usd(p.amount_cents)}** for **${v2.title}**.

${invoiceCard(v2)}

${v2.left_cents > 0 ? `${v2.next && v2.next.due ? `Your next payment of **${usd(v2.next.amount_cents)}** is due ${day(v2.next.due)}. We’ll send you a link a few days before.` : `**${usd(v2.left_cents)}** is left to pay.`}` : 'This invoice is now **paid in full**. Thank you for sponsoring TorqEvents.'}

The TorqEvents Team`, 'invoice:' + inv.id, null);
  if (env.TEAM_ALERT_TO) await mail(env, env.TEAM_ALERT_TO, '', `${v2.business} paid ${usd(p.amount_cents)}`, `Hi,

**${v2.business}** paid **${usd(p.amount_cents)}** on invoice ${v2.number} (${v2.title}) ${method === 'stripe' ? 'online' : 'by ' + (METHODS[method] || method)}.${v2.left_cents > 0 ? ` ${usd(v2.left_cents)} is still to come.` : ' It’s paid in full.'}

The TorqEvents Team`, 'invoice:' + inv.id, null);
  return true;
}

// Called from the Stripe webhook (tickets.js) for checkout sessions with metadata.kind = 'invoice'.
export async function stripePaid(env, o) {
  const md = o.metadata || {};
  if (o.payment_status !== 'paid' || !md.invoice || !md.payment) return;
  const inv = await first(env, 'SELECT * FROM biz_invoices WHERE id = ?', md.invoice);
  if (!inv || inv.status === 'void') return;
  await settle(env, inv, md.payment, { method: 'stripe', session: o.id, pi: o.payment_intent });
}

/* ---------------- who can see and send invoices ----------------
   Like Sponsor sales: only Wali (super admin) has it automatically. Everyone else, admins included,
   needs the switch on: their own setting wins, otherwise their group's. So a Block on someone always holds. */
async function invPerms(env, me) {
  if (me.super) return { view: true, send: true };
  if (env.TEST_MODE) { const t = me.tp || []; return { view: t.includes('invoices.view'), send: t.includes('invoices.send') }; }
  const h = { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` };
  const get = path => fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: h }).then(r => r.ok ? r.json() : []).catch(() => []);
  const [prof] = await get(`team_profiles?id=eq.${encodeURIComponent(me.id)}&select=perms,group_id`);
  if (!prof) return { view: false, send: false };
  const [grp] = prof.group_id ? await get(`team_groups?id=eq.${encodeURIComponent(prof.group_id)}&select=perms`) : [];
  const on = k => { const own = (prof.perms || {})[k]; if (typeof own === 'boolean') return own; return !!(grp && (grp.perms || {})[k] === true); };
  return { view: on('invoices.view'), send: on('invoices.send') };
}

/* ---------------- team routes: /api/inv/... ---------------- */
export async function route(ctx, path) {
  const { request, env } = ctx;
  if (path.startsWith('public/')) return publicRoute(ctx, path.slice(7));
  if (path.startsWith('mine')) return mine(ctx, path);
  let me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const P = await invPerms(env, me);
  const canSend = P.send, canView = P.send || P.view;
  me = { ...me, admin: !!me.super || (!!me.admin && canSend) }; // "manage" (paid another way, cancel, who sold it): Wali, or an admin who can send
  if (path === 'me') return json({ view: canView, send: canSend, manage: !!me.admin });
  if (!canView) return json({ error: 'You don’t have access to invoices. Ask an admin to switch on “See invoices” for you.' }, 403);
  const sendOnly = ['create', 'remind', 'link'], adminOnly = ['mark', 'void'];
  if (sendOnly.includes(path) && !canSend) return json({ error: 'You can see invoices but not send them. Ask an admin to switch on “Send invoices”.' }, 403);
  if (adminOnly.includes(path) && !me.admin) return json({ error: path === 'mark' ? 'Only admins can mark a payment as paid another way.' : 'Only admins can cancel an invoice.' }, 403);
  const url = new URL(request.url), method = request.method;
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    if (path === 'list') {
      const acct = str(url.searchParams.get('account'), 80);
      const ids = await all(env, 'SELECT id FROM biz_invoices WHERE account_id = ? ORDER BY created_at DESC', acct);
      const invoices = []; for (const r of ids) invoices.push(out(await load(env, r.id)));
      // Fill the form from their newest agreement, so making an invoice is mostly a tap.
      const ag = await first(env, "SELECT * FROM biz_agreements WHERE account_id = ? AND status IN ('signed','sent') ORDER BY created_at DESC LIMIT 1", acct);
      const f = ag ? J(ag.fields, {}) : {};
      const total = Number(f.total || f.price || 0);
      // Who sold it: admins pick from the sales team; it defaults to whoever has this sponsor's lead.
      let sellers = [], sold_by = null;
      if (me.admin) {
        sellers = (await roster(env, me)).filter(p => p.access).map(p => ({ id: p.id, name: p.name }));
        const acc = await first(env, 'SELECT name FROM biz_accounts WHERE id = ?', acct);
        const lead = acc ? await first(env, "SELECT owner_id FROM sales_leads WHERE owner_id IS NOT NULL AND lower(trim(business)) = lower(trim(?)) ORDER BY updated_at DESC LIMIT 1", acc.name).catch(() => null) : null;
        sold_by = lead && sellers.find(x => x.id === lead.owner_id) ? lead.owner_id : null;
      }
      return json({ invoices, can: { send: canSend, manage: !!me.admin }, sellers, sold_by, mode: payMode(env, request), prefill: ag ? { agreement_id: ag.id, title: ag.title || 'Sponsorship', total: total || null, to_name: ag.signer_name || f.signer_name || '', to_email: ag.signer_email || f.signer_email || '' } : null });
    }
    // Every invoice for the Team Hub's Invoices page (newest first), loaded in a few queries.
    if (path === 'all') {
      const invs = await all(env, 'SELECT i.*, a.name AS business FROM biz_invoices i LEFT JOIN biz_accounts a ON a.id = i.account_id ORDER BY i.created_at DESC LIMIT 500');
      const pays = await all(env, 'SELECT p.* FROM biz_invoice_payments p JOIN (SELECT id FROM biz_invoices ORDER BY created_at DESC LIMIT 500) x ON x.id = p.invoice_id ORDER BY p.seq');
      const by = {}; pays.forEach(p => (by[p.invoice_id] = by[p.invoice_id] || []).push(p));
      const invoices = invs.map(inv => {
        const ps = by[inv.id] || [], paid = ps.filter(p => p.status === 'paid').reduce((a, p) => a + p.amount_cents, 0);
        const o = out({ ...inv, business: inv.business || '', payments: ps, paid_cents: paid, left_cents: inv.total_cents - paid, next: ps.find(p => p.status !== 'paid') || null });
        o.account_id = inv.account_id;
        if (!me.admin) delete o.sold_by_name;
        return o;
      });
      return json({ invoices, can: { send: canSend, manage: !!me.admin }, mode: payMode(env, request) });
    }
    // Sponsors to pick from when making a new invoice.
    if (path === 'accounts') {
      if (!canSend) return json({ error: 'You can see invoices but not send them.' }, 403);
      const rows = await all(env, "SELECT a.id, a.name, a.status, a.package, a.price_cents, (SELECT name FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_name, (SELECT email FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_email FROM biz_accounts a ORDER BY (a.status = 'active') DESC, a.name");
      return json({ accounts: rows });
    }
    if (path === 'create' && method === 'POST') {
      const acc = await first(env, 'SELECT * FROM biz_accounts WHERE id = ?', str(body.account_id, 80));
      if (!acc) return json({ error: 'That sponsor account wasn’t found.' }, 404);
      const title = str(body.title, 140), email = str(body.to_email, 160).toLowerCase(), name = str(body.to_name, 100);
      const pays = (Array.isArray(body.payments) ? body.payments : []).slice(0, 4).map(p => ({ amount_cents: Math.round(Number(p.amount) * 100), due: /^\d{4}-\d{2}-\d{2}$/.test(p.due || '') ? p.due : null }));
      if (!title) return json({ error: 'Say what the invoice is for.' }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Add the email the invoice goes to.' }, 400);
      if (!pays.length || pays.some(p => !Number.isFinite(p.amount_cents) || p.amount_cents < 100)) return json({ error: 'Each payment needs to be at least $1.' }, 400);
      const total = pays.reduce((a, p) => a + p.amount_cents, 0);
      if (total > 10000000) return json({ error: 'That total is too high for one invoice.' }, 400);
      const yr = new Date().getFullYear();
      const cnt = await first(env, "SELECT COUNT(*) AS n FROM biz_invoices WHERE number LIKE ?", `INV-${yr}-%`);
      const number = `INV-${yr}-${String((cnt ? cnt.n : 0) + 1).padStart(4, '0')}`;
      const id = uid(), T = now();
      // Admins choose who sold it. Anyone else sending an invoice is credited themselves.
      let seller = null;
      if (me.admin) { if (body.sold_by) { seller = (await roster(env, me)).find(p => p.access && p.id === String(body.sold_by)); if (!seller) return json({ error: 'Pick someone from the sales team, or “Nobody”.' }, 400); } }
      else seller = { id: me.id, name: me.name };
      const st = [env.DB.prepare('INSERT INTO biz_invoices (id, number, account_id, agreement_id, title, note, total_cents, to_name, to_email, status, created_by, created_by_name, created_at, sold_by, sold_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, number, acc.id, str(body.agreement_id, 80) || null, title, str(body.note, 600) || null, total, name || null, email, 'open', me.id, me.name, T, seller ? seller.id : null, seller ? seller.name : null)];
      pays.forEach((p, i) => st.push(env.DB.prepare('INSERT INTO biz_invoice_payments (id, invoice_id, seq, amount_cents, due, status) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), id, i + 1, p.amount_cents, p.due, 'due')));
      await env.DB.batch(st);
      const t = await newToken(env, id);
      let v = await load(env, id), sent = false;
      if (body.send !== false) {
        await run(env, 'UPDATE biz_invoices SET sent_at = ? WHERE id = ?', now(), id); v = await load(env, id);
        sent = (await mail(env, email, name || acc.name, `Invoice ${number} from TorqEvents · ${usd(v.next.amount_cents)} due${v.next.due ? ' ' + dayShort(v.next.due) : ''}`, inviteBody(v, payLink(env, t)), 'invoice:' + id, me)).ok;
      }
      return json({ ok: true, invoice: out(v), link: payLink(env, t), sent });
    }
    const inv = body.id ? await load(env, str(body.id, 80)) : null;
    if (['remind', 'link', 'mark', 'void'].includes(path) && !inv) return json({ error: 'That invoice wasn’t found.' }, 404);
    if (path === 'remind' && method === 'POST') {
      if (inv.status !== 'open' || !inv.next) return json({ error: 'Nothing is due on this invoice.' }, 400);
      const t = await newToken(env, inv.id);
      const r = await mail(env, inv.to_email, inv.to_name || inv.business, `Reminder: ${usd(inv.next.amount_cents)} due for invoice ${inv.number}`, `Hi {{first_name}},

A friendly reminder that **${usd(inv.next.amount_cents)}**${inv.next.due ? ` is due ${day(inv.next.due)}` : ' is due'} for **${inv.title}**.

${invoiceCard(inv)}

[Pay ${usd(inv.next.amount_cents)} securely](${payLink(env, t)})

Already paid? Thank you, you can ignore this.

The TorqEvents Team`, 'invoice:' + inv.id, me);
      return json({ ok: r.ok, error: r.ok ? undefined : 'The email couldn’t be sent. Copy the pay link instead.' });
    }
    if (path === 'link' && method === 'POST') return json({ link: payLink(env, await newToken(env, inv.id)) });
    if (path === 'mark' && method === 'POST') {
      if (inv.status !== 'open' || !inv.next) return json({ error: 'Nothing is due on this invoice.' }, 400);
      const m = METHODS[body.method] ? body.method : 'other';
      await settle(env, inv, inv.next.id, { method: m, by: me });
      return json({ ok: true, invoice: out(await load(env, inv.id)) });
    }
    if (path === 'void' && method === 'POST') {
      if (inv.status === 'paid') return json({ error: 'A paid invoice can’t be cancelled. Refund it in Stripe instead.' }, 400);
      await run(env, "UPDATE biz_invoices SET status = 'void', voided_at = ? WHERE id = ?", now(), inv.id);
      return json({ ok: true });
    }
    if (path === 'view') {
      const v = await load(env, str(url.searchParams.get('id'), 80));
      if (!v) return json({ error: 'That invoice wasn’t found.' }, 404);
      return json({ invoice: out(v), link: payLink(env, await newToken(env, v.id)) });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: 'Something went wrong: ' + e.message }, 500); }
}

/* ---------------- sponsor side, signed into Business Manager ---------------- */
async function mine(ctx, path) {
  const { request, env } = ctx;
  const s = await bizUser(request, env);
  if (!s) return json({ error: 'Please sign in again.' }, 401);
  if (path === 'mine') {
    const ids = await all(env, "SELECT id FROM biz_invoices WHERE account_id = ? AND status != 'void' ORDER BY created_at DESC", s.acct.id);
    const invoices = []; for (const r of ids) invoices.push(pub(out(await load(env, r.id))));
    return json({ invoices });
  }
  if (path === 'mine/open' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const inv = await first(env, "SELECT id FROM biz_invoices WHERE id = ? AND account_id = ? AND status != 'void'", str(b.id, 80), s.acct.id);
    if (!inv) return json({ error: 'That invoice wasn’t found.' }, 404);
    return json({ url: payLink(env, await newToken(env, inv.id)) });
  }
  return json({ error: 'Not found' }, 404);
}

/* ---------------- public pay page: /api/inv/public/... ---------------- */
async function publicRoute(ctx, path) {
  const { request, env } = ctx;
  try {
    const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const t = request.method === 'GET' ? url.searchParams.get('t') : body.t;
    let v = await byToken(env, t);
    if (!v) return json({ error: 'This pay link isn’t valid. Ask TorqEvents for a new one, or open the invoice from TORQ Business Manager.' }, 404);
    if (v.status === 'void') return json({ error: 'This invoice was cancelled by TorqEvents. Nothing is due.' }, 410);
    if (path === 'view') {
      // Coming back from Stripe: confirm the payment right away instead of waiting for the webhook.
      const sid = url.searchParams.get('session');
      if (sid && /^cs_[A-Za-z0-9_]+$/.test(sid) && env.STRIPE_SECRET_KEY) {
        try { const sess = await stripe(env, 'checkout/sessions/' + sid, null, 'GET'); if (sess.metadata && sess.metadata.invoice === v.id) { await stripePaid(env, sess); v = await load(env, v.id); } } catch (e) {}
      }
      return json({ invoice: pub(out(v)), mode: payMode(env, request) });
    }
    if (path === 'pay' && request.method === 'POST') {
      if (v.status !== 'open' || !v.next) return json({ error: 'This invoice is already paid. Thank you!' }, 400);
      if (!env.STRIPE_SECRET_KEY) return json({ error: 'Online payments aren’t turned on yet. Contact support@torqevents.com.' }, 503);
      const p = v.next, count = v.payments.length;
      const params = {
        mode: 'payment',
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: p.amount_cents, product_data: { name: v.title, description: `Invoice ${v.number}${count > 1 ? ` · payment ${p.seq} of ${count}` : ''}` } } }],
        customer_email: v.to_email || undefined,
        success_url: `${portal(env)}/invoice#t=${t}&session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${portal(env)}/invoice#t=${t}`,
        metadata: { kind: 'invoice', invoice: v.id, payment: p.id, number: v.number },
        payment_intent_data: { description: `TorqEvents ${v.number}: ${v.title}`.slice(0, 300), receipt_email: v.to_email || undefined, statement_descriptor_suffix: 'SPONSOR', metadata: { kind: 'invoice', invoice: v.id, payment: p.id, number: v.number } },
        branding_settings: { background_color: '#0b0a09', button_color: '#e2222c', border_style: 'rounded', display_name: 'TorqEvents' },
        custom_text: { submit: { message: `Paying TorqEvents invoice ${v.number}. You’ll get a receipt by email.` } },
      };
      let sess;
      try { sess = await stripe(env, 'checkout/sessions', params); }
      catch (x) {
        if (!/branding_settings|statement_descriptor/i.test(x.message)) throw x;
        delete params.branding_settings; delete params.payment_intent_data.statement_descriptor_suffix;
        sess = await stripe(env, 'checkout/sessions', params);
      }
      return json({ url: sess.url });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: 'Something went wrong. Try again in a moment.' }, 500); }
}
