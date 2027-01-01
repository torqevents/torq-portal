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
// What we sell. Invoices are always for one of these. 5% tax and a 3% processing fee are added by default (each can be turned off).
export const PKGS = { ignition: { name: 'Ignition', cents: 63500 }, turbo: { name: 'Turbo', cents: 120000 }, redline: { name: 'Redline', cents: 520000 } };
const TAX = 0.05, FEE = 0.03;
const clean = (v, n) => str(v, n).replace(/\|/g, '/');
// Who it's billed to: everything an invoice needs.
function readContact(body) {
  const a = body.to_address || {};
  const address = { line1: clean(a.line1, 120), line2: clean(a.line2, 120), city: clean(a.city, 80), state: clean(a.state, 40), zip: clean(a.zip, 20) };
  const c = { note: str(body.note, 600) || null, to_name: clean(body.to_name, 100), to_email: str(body.to_email, 160).toLowerCase(), to_phone: clean(body.to_phone, 40), address };
  if (!c.to_name) return { error: 'Add the contact’s name.' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.to_email)) return { error: 'Add the email the invoice goes to.' };
  if (!c.to_phone) return { error: 'Add their phone number.' };
  if (!address.line1 || !address.city || !address.state || !address.zip) return { error: 'Add their billing address: street, city, state and ZIP.' };
  return c;
}
// Reads the invoice form. Returns the fields to save, or { error }.
function readForm(body, me) {
  const pk = PKGS[body.package]; if (!pk) return { error: 'Pick the package: Ignition, Turbo or Redline.' };
  const season = clean(body.season, 40);
  const sub = me.price && body.price != null && body.price !== '' ? Math.round(Number(String(body.price).replace(/[$,]/g, '')) * 100) : pk.cents;
  if (!Number.isFinite(sub) || sub < 100) return { error: 'The price needs to be at least $1.' };
  const tax = body.tax === false ? 0 : Math.round(sub * TAX), fee = body.fee === false ? 0 : Math.round(sub * FEE);
  const total = sub + tax + fee;
  const c = readContact(body); if (c.error) return c;
  const f = { package: body.package, title: `${pk.name} sponsorship${season ? ' — ' + season : ''}`, sub, tax, fee, total, ...c };
  f.pays = (Array.isArray(body.payments) ? body.payments : []).slice(0, 4).map(p => ({ amount_cents: Math.round(Number(p.amount) * 100), due: /^\d{4}-\d{2}-\d{2}$/.test(p.due || '') ? p.due : null }));
  if (!f.pays.length || f.pays.some(p => !Number.isFinite(p.amount_cents) || p.amount_cents < 100)) return { error: 'Each payment needs to be at least $1.' };
  if (f.pays.reduce((t, p) => t + p.amount_cents, 0) !== total) return { error: `The payments need to add up to ${usd(total)}.` };
  return f;
}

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
  return { ...inv, business: acc ? acc.name : (inv.business || ''), payments: pays, paid_cents: paid, left_cents: inv.total_cents - paid, next };
}
// Sponsors never see who on the team sold it.
const pub = o => { const { sold_by_name, sold_by, ...rest } = o; return rest; };
const out = v => ({ id: v.id, number: v.number, title: v.title, note: v.note, business: v.business, to_name: v.to_name, to_email: v.to_email, to_phone: v.to_phone || null, to_address: J(v.to_address, null), package: v.package || null, subtotal_cents: v.subtotal_cents ?? v.total_cents, tax_cents: v.tax_cents || 0, fee_cents: v.fee_cents || 0, sold_by_name: v.sold_by_name || null, sold_by: v.sold_by || null, agreement_id: v.agreement_id || null, total_cents: v.total_cents, paid_cents: v.paid_cents, left_cents: v.left_cents, status: v.status, created_at: v.created_at, sent_at: v.sent_at, paid_at: v.paid_at, voided_at: v.voided_at,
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
  const lines = [`::invoice | ${v.number} | ${v.next ? usd(v.next.amount_cents) : usd(0)} | ${v.next && v.next.due ? 'Due ' + day(v.next.due) : v.status === 'paid' ? 'Paid in full' : 'Due now'} | ${String(v.business || v.to_name || '').replace(/\|/g, '/')} | ${day(String(v.sent_at || v.created_at || now()).slice(0, 10))}`];
  const sub = v.subtotal_cents ?? v.total_cents;
  lines.push(`::iline | ${v.title} | ${usd(sub)}`);
  if (v.tax_cents) lines.push(`::ipay | Sales tax (5%) | ${usd(v.tax_cents)}`);
  if (v.fee_cents) lines.push(`::ipay | Processing fee (3%) | ${usd(v.fee_cents)}`);
  if (n > 1 && (v.tax_cents || v.fee_cents)) lines.push(`::iline | Total, paid in ${n} payments | ${usd(v.total_cents)}`);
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

async function cancelMail(env, inv, by) {
  return mail(env, inv.to_email, inv.to_name || inv.business, `Invoice ${inv.number} from TorqEvents was cancelled`, `Hi {{first_name}},

We cancelled invoice **${inv.number}** for **${inv.title}**${inv.left_cents < inv.total_cents ? '' : ` (${usd(inv.total_cents)})`}. Nothing more is due on it, and its pay link no longer works.${inv.paid_cents ? `\n\nThe ${usd(inv.paid_cents)} you already paid is not affected. We’ll reach out if anything needs to change.` : ''}

Questions? Just reply to this email.

The TorqEvents Team`, 'invoice:' + inv.id, by);
}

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
// Every invoice switch. Set per person (or per group) in People. Wali has all of them.
export const INV_KEYS = { view: 'invoices.view', all: 'invoices.all', send: 'invoices.send', edit: 'invoices.edit', remind: 'invoices.remind', mark: 'invoices.mark', cancel: 'invoices.cancel', delete: 'invoices.delete', price: 'invoices.price', seller: 'invoices.seller', booked: 'invoices.booked' };
async function invPerms(env, me) {
  const P = {};
  if (me.super) { Object.keys(INV_KEYS).forEach(k => P[k] = true); return P; }
  let on;
  if (env.TEST_MODE) { const t = me.tp || []; on = k => t.includes(k); }
  else {
    const h = { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}` };
    const get = path => fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: h }).then(r => r.ok ? r.json() : []).catch(() => []);
    const [prof] = await get(`team_profiles?id=eq.${encodeURIComponent(me.id)}&select=perms,group_id`);
    const [grp] = prof && prof.group_id ? await get(`team_groups?id=eq.${encodeURIComponent(prof.group_id)}&select=perms`) : [];
    on = k => { if (!prof) return false; const own = (prof.perms || {})[k]; if (typeof own === 'boolean') return own; return !!(grp && (grp.perms || {})[k] === true); };
  }
  Object.entries(INV_KEYS).forEach(([k, key]) => P[k] = on(key));
  // Any invoice action needs the page, so it turns "See invoices" on too.
  if (Object.entries(P).some(([k, v]) => v && k !== 'view')) P.view = true;
  return P;
}

/* ---------------- sponsorships coming to an end ---------------- */
const todayET = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const daysTo = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(todayET() + 'T00:00:00Z')) / 864e5);
// Sponsorships ending in the next 30 days, or that ended in the last 30 days and weren't renewed.
export async function endings(env) {
  const rows = await all(env, "SELECT id, name, package, price_cents, ends_on, status, (SELECT name FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_name, (SELECT email FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_email FROM biz_accounts a WHERE package != 'house' AND status != 'ended' AND ends_on IS NOT NULL AND ends_on BETWEEN date(?, '-30 days') AND date(?, '+30 days') ORDER BY ends_on", todayET(), todayET()).catch(() => []);
  return rows.map(a => ({ ...a, days: daysTo(a.ends_on) }));
}
// Once a day (8 AM Eastern, from the cron): one email to the team about sponsorships that end in 30 days, 7 days, or ended.
export async function sponsorEndAlerts(env) {
  const list = (await endings(env)).filter(a => a.days <= 30);
  const due = [];
  for (const a of list) {
    const stage = a.days <= 0 ? 'ended' : a.days <= 7 ? '7' : '30';
    const seen = await first(env, 'SELECT 1 AS x FROM biz_end_alerts WHERE account_id = ? AND ends_on = ? AND stage = ?', a.id, a.ends_on, stage).catch(() => null);
    if (!seen) due.push({ ...a, stage });
  }
  if (!due.length || !env.TEAM_ALERT_TO) return;
  const line = a => `- **${a.name}** (${(PKGS[a.package] || { name: a.package || 'Custom' }).name}) ${a.days < 0 ? `ended ${day(a.ends_on)}` : a.days === 0 ? 'ends **today**' : `ends ${day(a.ends_on)}, in ${a.days} day${a.days === 1 ? '' : 's'}`}`;
  const r = await mail(env, env.TEAM_ALERT_TO, '', due.length === 1 ? `Sponsorship ${due[0].days <= 0 ? 'ended' : 'ending soon'}: ${due[0].name}` : `${due.length} sponsorships ending soon`, `Hi,

${due.length === 1 ? 'This sponsorship is' : 'These sponsorships are'} coming to an end:

${due.map(line).join('\n')}

Send a renewal invoice from the Team Hub: Invoices, then “Ending soon”.

[Open Invoices](${portal(env)}/hub#/invoices)

The TorqEvents Team`, 'sponsor-endings', null);
  if (r.ok) for (const a of due) await run(env, 'INSERT OR IGNORE INTO biz_end_alerts (account_id, ends_on, stage, sent_at) VALUES (?, ?, ?, ?)', a.id, a.ends_on, a.stage, now());
}

/* ---------------- team routes: /api/inv/... ---------------- */
export async function route(ctx, path) {
  const { request, env } = ctx;
  if (path.startsWith('public/')) return publicRoute(ctx, path.slice(7));
  if (path.startsWith('mine')) return mine(ctx, path);
  let me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const P = await invPerms(env, me);
  const canSend = P.send, canView = P.view;
  if (path === 'me') return json(P);
  if (!canView) return json({ error: 'You don’t have access to invoices. Ask Wali to switch on “See invoices” for you in People.' }, 403);
  // Each action has its own switch.
  const NEED = { create: ['send', 'Create & send invoices'], list: [null], update: ['edit', 'Edit invoices'], remind: ['remind', 'Send reminders & copy pay links'], link: ['remind', 'Send reminders & copy pay links'], mark: ['mark', 'Mark paid another way'], void: ['cancel', 'Cancel invoices'], delete: ['delete', 'Delete invoices'] };
  if (NEED[path] && NEED[path][0] && !P[NEED[path][0]]) return json({ error: `You don’t have “${NEED[path][1]}”. Ask Wali to switch it on for you in People.` }, 403);
  if (path === 'list' && !P.send && !P.edit) return json({ error: 'You can’t make or edit invoices.' }, 403);
  // Without "See everyone's invoices", people only see and act on invoices they made or that count toward them.
  const mineOnly = !P.all;
  const visible = inv => !mineOnly || inv.created_by === me.id || inv.sold_by === me.id;
  const url = new URL(request.url), method = request.method;
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    if (path === 'list') {
      const acct = str(url.searchParams.get('account'), 80);
      const invoices = [];
      // Fill the form from their newest agreement, so making an invoice is mostly a tap.
      const ag = await first(env, "SELECT * FROM biz_agreements WHERE account_id = ? AND status IN ('signed','sent') ORDER BY created_at DESC LIMIT 1", acct);
      const f = ag ? J(ag.fields, {}) : {};
      const total = Number(f.total || f.price || 0);
      // Who sold it: people with "Choose who sold it" pick from the sales team; it defaults to whoever has this sponsor's lead.
      let sellers = [], sold_by = null;
      if (P.seller) {
        sellers = (await roster(env, me)).filter(p => p.access).map(p => ({ id: p.id, name: p.name }));
        const acc = await first(env, 'SELECT name FROM biz_accounts WHERE id = ?', acct);
        const lead = acc ? await first(env, "SELECT owner_id FROM sales_leads WHERE owner_id IS NOT NULL AND lower(trim(business)) = lower(trim(?)) ORDER BY updated_at DESC LIMIT 1", acc.name).catch(() => null) : null;
        sold_by = lead && sellers.find(x => x.id === lead.owner_id) ? lead.owner_id : null;
      }
      return json({ invoices, can: P, sellers, sold_by, mode: payMode(env, request), prefill: ag ? { agreement_id: ag.id, package: PKGS[f.package] ? f.package : null, title: ag.title || 'Sponsorship', total: total || null, to_name: ag.signer_name || f.signer_name || '', to_email: ag.signer_email || f.signer_email || '' } : null });
    }
    // Every invoice for the Team Hub's Invoices page (newest first), loaded in a few queries.
    if (path === 'all') {
      const invs = (await all(env, 'SELECT i.*, COALESCE(a.name, i.business) AS business FROM biz_invoices i LEFT JOIN biz_accounts a ON a.id = i.account_id ORDER BY i.created_at DESC LIMIT 500')).filter(visible);
      const pays = await all(env, 'SELECT p.* FROM biz_invoice_payments p JOIN (SELECT id FROM biz_invoices ORDER BY created_at DESC LIMIT 500) x ON x.id = p.invoice_id ORDER BY p.seq');
      const by = {}; pays.forEach(p => (by[p.invoice_id] = by[p.invoice_id] || []).push(p));
      const invoices = invs.map(inv => {
        const ps = by[inv.id] || [], paid = ps.filter(p => p.status === 'paid').reduce((a, p) => a + p.amount_cents, 0);
        const o = out({ ...inv, business: inv.business || '', payments: ps, paid_cents: paid, left_cents: inv.total_cents - paid, next: ps.find(p => p.status !== 'paid') || null });
        o.account_id = inv.account_id;
        if (!P.seller && !P.all) delete o.sold_by_name;
        return o;
      });
      return json({ invoices, can: P, mode: payMode(env, request), endings: P.booked ? await endings(env) : [] });
    }
    // Who a new invoice can be for. Booked sponsors (Business Manager) only for Wali.
    // Leads from Sponsor sales: search as you type. Team members only find their own leads; Wali and admins find all.
    if (path === 'accounts') {
      if (!canSend) return json({ error: 'You can see invoices but not send them.' }, 403);
      // Booked sponsors: everyone with "See booked sponsors". Others only see the sponsors they worked on (their leads, or invoices counted toward them).
      const rows = await all(env, `SELECT a.id, a.name, a.status, a.package, a.price_cents, (SELECT name FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_name, (SELECT email FROM biz_users u WHERE u.account_id = a.id ORDER BY created_at LIMIT 1) AS user_email FROM biz_accounts a WHERE a.package != 'house' ${P.booked ? '' : "AND (lower(trim(a.name)) IN (SELECT lower(trim(business)) FROM sales_leads WHERE owner_id = ? OR created_by = ?) OR a.id IN (SELECT account_id FROM biz_invoices WHERE sold_by = ? OR created_by = ?))"} ORDER BY (a.status = 'active') DESC, a.name`, ...(P.booked ? [] : [me.id, me.id, me.id, me.id]));
      const q = str(url.searchParams.get('q'), 80).toLowerCase();
      const mine = me.super ? '' : 'AND (owner_id = ? OR created_by = ?)';
      const args = me.super ? [] : [me.id, me.id];
      const leads = await all(env, `SELECT id, business, contact_name, email, phone, city, package, status, owner_id, owner_name FROM sales_leads WHERE archived = 0 ${mine} ${q ? "AND (lower(business) LIKE ? OR lower(COALESCE(contact_name, '')) LIKE ? OR lower(COALESCE(email, '')) LIKE ?)" : ''} ORDER BY CASE status WHEN 'onboarded' THEN 0 WHEN 'interested' THEN 1 ELSE 2 END, updated_at DESC LIMIT 30`, ...args, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])).catch(() => []);
      return json({ accounts: rows, leads, booked: !!P.booked });
    }
    if (path === 'create' && method === 'POST') {
      // A sponsor with a Business Manager account, or anyone typed in (no account yet: account_id is left empty).
      let acc;
      if (body.account_id) { acc = await first(env, 'SELECT * FROM biz_accounts WHERE id = ?', str(body.account_id, 80)); if (!acc) return json({ error: 'That sponsor account wasn’t found.' }, 404); }
      else { const bn = clean(body.business, 120); if (!bn) return json({ error: 'Add the business name.' }, 400); acc = { id: '', name: bn }; }
      const f = readForm(body, P); if (f.error) return json({ error: f.error }, 400);
      const yr = new Date().getFullYear();
      // Next number for the year (never reused, even after a delete).
      const mx = await first(env, "INSERT INTO biz_invoice_seq (year, n) VALUES (?, (SELECT COALESCE(MAX(CAST(substr(number, 10) AS INTEGER)), 0) + 1 FROM biz_invoices WHERE number LIKE ?)) ON CONFLICT(year) DO UPDATE SET n = n + 1 RETURNING n", yr, `INV-${yr}-%`);
      const number = `INV-${yr}-${String(mx.n).padStart(4, '0')}`;
      const id = uid(), T = now();
      // A new invoice always counts toward whoever makes it. "Change who sold it" lets someone change that later when editing.
      const seller = { id: me.id, name: me.name };
      const st = [env.DB.prepare('INSERT INTO biz_invoices (id, number, account_id, agreement_id, title, note, total_cents, to_name, to_email, status, created_by, created_by_name, created_at, sold_by, sold_by_name, business, package, subtotal_cents, tax_cents, fee_cents, to_phone, to_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, number, acc.id, str(body.agreement_id, 80) || null, f.title, f.note, f.total, f.to_name, f.to_email, 'open', me.id, me.name, T, seller ? seller.id : null, seller ? seller.name : null, acc.name, f.package, f.sub, f.tax, f.fee, f.to_phone || null, JSON.stringify(f.address))];
      f.pays.forEach((p, i) => st.push(env.DB.prepare('INSERT INTO biz_invoice_payments (id, invoice_id, seq, amount_cents, due, status) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), id, i + 1, p.amount_cents, p.due, 'due')));
      await env.DB.batch(st);
      const t = await newToken(env, id);
      let v = await load(env, id), sent = false;
      if (body.send !== false) {
        await run(env, 'UPDATE biz_invoices SET sent_at = ? WHERE id = ?', now(), id); v = await load(env, id);
        sent = (await mail(env, f.to_email, f.to_name || acc.name, `Invoice ${number} from TorqEvents · ${usd(v.next.amount_cents)} due${v.next.due ? ' ' + dayShort(v.next.due) : ''}`, inviteBody(v, payLink(env, t)), 'invoice:' + id, me)).ok;
      }
      return json({ ok: true, invoice: out(v), link: payLink(env, t), sent });
    }
    const inv = body.id ? await load(env, str(body.id, 80)) : null;
    if (['remind', 'link', 'mark', 'void', 'update', 'delete'].includes(path) && (!inv || !visible(inv))) return json({ error: 'That invoice wasn’t found.' }, 404);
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
      if (inv.status === 'void') return json({ ok: true });
      await run(env, "UPDATE biz_invoices SET status = 'void', voided_at = ? WHERE id = ?", now(), inv.id);
      const emailed = body.notify !== false && inv.to_email ? (await cancelMail(env, inv, me)).ok : false;
      return json({ ok: true, emailed });
    }
    // Delete: gone for good. Only when nothing was paid on it (paid money keeps its record; cancel those instead).
    if (path === 'delete' && method === 'POST') {
      if (inv.paid_cents > 0) return json({ error: 'Money was paid on this invoice, so it can’t be deleted. Cancel it instead, or refund it in Stripe.' }, 400);
      const emailed = body.notify !== false && inv.status === 'open' && inv.sent_at && inv.to_email ? (await cancelMail(env, inv, me)).ok : false;
      await env.DB.batch([env.DB.prepare('DELETE FROM biz_invoice_tokens WHERE invoice_id = ?').bind(inv.id), env.DB.prepare('DELETE FROM biz_invoice_payments WHERE invoice_id = ?').bind(inv.id), env.DB.prepare('DELETE FROM biz_invoices WHERE id = ?').bind(inv.id)]);
      return json({ ok: true, emailed });
    }
    // Edit. Nothing paid yet: change anything. Part paid: only the contact, billing details, note and the due dates of what's left.
    if (path === 'update' && method === 'POST') {
      if (inv.status !== 'open') return json({ error: inv.status === 'paid' ? 'This invoice is paid, so it can’t be changed.' : 'This invoice was cancelled.' }, 400);
      const st = [];
      if (inv.paid_cents > 0) {
        const f = readContact(body); if (f.error) return json({ error: f.error }, 400);
        st.push(env.DB.prepare('UPDATE biz_invoices SET to_name = ?, to_email = ?, to_phone = ?, to_address = ?, note = ? WHERE id = ?').bind(f.to_name, f.to_email, f.to_phone || null, JSON.stringify(f.address), f.note, inv.id));
        const dues = Array.isArray(body.dues) ? body.dues : [];
        inv.payments.filter(p => p.status !== 'paid').forEach(p => { const d = dues.find(x => x.id === p.id); if (d && (d.due === null || /^\d{4}-\d{2}-\d{2}$/.test(d.due || ''))) st.push(env.DB.prepare('UPDATE biz_invoice_payments SET due = ? WHERE id = ? AND status != \'paid\'').bind(d.due || null, p.id)); });
      } else {
        const f = readForm(body, P); if (f.error) return json({ error: f.error }, 400);
        const bn = inv.account_id ? null : clean(body.business, 120) || inv.business;
        st.push(env.DB.prepare('UPDATE biz_invoices SET title = ?, note = ?, total_cents = ?, to_name = ?, to_email = ?, to_phone = ?, to_address = ?, package = ?, subtotal_cents = ?, tax_cents = ?, fee_cents = ?, business = COALESCE(?, business) WHERE id = ?')
          .bind(f.title, f.note, f.total, f.to_name, f.to_email, f.to_phone || null, JSON.stringify(f.address), f.package, f.sub, f.tax, f.fee, bn, inv.id));
        st.push(env.DB.prepare('DELETE FROM biz_invoice_payments WHERE invoice_id = ?').bind(inv.id));
        f.pays.forEach((p, i) => st.push(env.DB.prepare('INSERT INTO biz_invoice_payments (id, invoice_id, seq, amount_cents, due, status) VALUES (?, ?, ?, ?, ?, ?)').bind(uid(), inv.id, i + 1, p.amount_cents, p.due, 'due')));
        if (P.seller && 'sold_by' in body) {
          const seller = body.sold_by ? (await roster(env, me)).find(p => p.access && p.id === String(body.sold_by)) : null;
          if (body.sold_by && !seller) return json({ error: 'Pick someone from the sales team, or “Nobody”.' }, 400);
          st.push(env.DB.prepare('UPDATE biz_invoices SET sold_by = ?, sold_by_name = ? WHERE id = ?').bind(seller ? seller.id : null, seller ? seller.name : null, inv.id));
        }
      }
      await env.DB.batch(st);
      let v = await load(env, inv.id), emailed = false;
      if (body.notify !== false) {
        const t = await newToken(env, v.id);
        if (!v.sent_at) await run(env, 'UPDATE biz_invoices SET sent_at = ? WHERE id = ?', now(), v.id);
        v = await load(env, v.id);
        emailed = (await mail(env, v.to_email, v.to_name || v.business, `Updated invoice ${v.number} from TorqEvents · ${usd(v.next.amount_cents)} due${v.next.due ? ' ' + dayShort(v.next.due) : ''}`, `Hi {{first_name}},

We updated your invoice from TorqEvents for **${v.title}**. This one replaces the one we sent before.

${invoiceCard(v)}

[Pay ${usd(v.next.amount_cents)} securely](${payLink(env, t)})

Questions? Just reply to this email.

The TorqEvents Team`, 'invoice:' + v.id, me)).ok;
      }
      return json({ ok: true, invoice: out(v), emailed });
    }
    if (path === 'view') {
      const v = await load(env, str(url.searchParams.get('id'), 80));
      if (!v || !visible(v)) return json({ error: 'That invoice wasn’t found.' }, 404);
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
