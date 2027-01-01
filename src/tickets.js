// TORQ Tickets: storefront API, Stripe checkout + webhook, QR tickets, team scanning, sales tracking.
// Everything lives in Cloudflare D1 (tix_* tables). Payments go through Stripe Checkout.
//
// Secrets (Cloudflare dashboard → Settings → Variables and Secrets):
//   STRIPE_SECRET_KEY      sk_live_… (or sk_test_… while testing)
//   STRIPE_WEBHOOK_SECRET  whsec_… from the Stripe webhook pointing at https://tickets.torqevents.com/api/tix/stripe
// Without a Stripe key, preview addresses (not *.torqevents.com) run a test checkout so the flow can be tried.
import { json, requireTeam, EMAIL_RE, clean } from './lib/server.js';
import * as invoices from './invoices.js';
import { sendOrderEmail, sendRefundEmail, sendCodeEmail, ticketUrl } from './tickets-mail.js';

const now = () => new Date().toISOString();
const s = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const rid = (n = 20) => { const b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map(x => ALPHA[x % ALPHA.length]).join(''); };
export const shortCode = token => String(token || '').slice(-6).toUpperCase();
const HOLD_MIN = 31; // unpaid checkouts hold their tickets this long (Stripe sessions expire after 30 min)

const isDemoHost = request => !/(^|\.)torqevents\.com$/i.test(new URL(request.url).hostname);
export const payMode = (env, request) => env.STRIPE_SECRET_KEY ? (env.STRIPE_SECRET_KEY.startsWith('sk_live') ? 'live' : 'test') : (isDemoHost(request) ? 'demo' : 'off');

/* ---------------- Stripe ---------------- */
function form(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out); else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out.join('&');
}
export async function stripe(env, path, params, method = 'POST') {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method, headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: method === 'GET' ? undefined : form(params || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || `Stripe error ${r.status}`);
  return j;
}
async function verifyStripe(env, payload, header) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).map(([k, ...v]) => [k, v.join('=')]));
  const t = parts.t, sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${payload}`)))].map(b => b.toString(16).padStart(2, '0')).join('');
  return sigs.some(x => x.length === mac.length && [...x].reduce((a, c, i) => a | (c.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0);
}

/* ---------------- Inventory ---------------- */
async function getEvent(env, idOrSlug) {
  if (idOrSlug) return env.DB.prepare('SELECT * FROM tix_events WHERE id = ? OR slug = ?').bind(idOrSlug, idOrSlug).first();
  return (await env.DB.prepare("SELECT * FROM tix_events WHERE status IN ('on_sale','sold_out','paused') AND COALESCE(ends_at,'9999') > ? ORDER BY starts_at LIMIT 1").bind(now()).first())
    || env.DB.prepare('SELECT * FROM tix_events ORDER BY starts_at DESC LIMIT 1').first();
}
async function typesWithStock(env, eventId) {
  const types = (await env.DB.prepare('SELECT * FROM tix_types WHERE event_id = ? ORDER BY sort, price_cents').bind(eventId).all()).results || [];
  const since = new Date(Date.now() - HOLD_MIN * 60e3).toISOString();
  const pend = (await env.DB.prepare("SELECT items FROM tix_orders WHERE event_id = ? AND status = 'pending' AND created_at > ?").bind(eventId, since).all()).results || [];
  const held = {};
  for (const o of pend) for (const it of JSON.parse(o.items || '[]')) held[it.type_id] = (held[it.type_id] || 0) + it.qty;
  const t = now();
  return types.map(x => {
    const remaining = x.capacity == null ? null : Math.max(0, x.capacity - x.sold - (held[x.id] || 0));
    const ended = !!(x.sales_end && x.sales_end < t);
    return { ...x, held: held[x.id] || 0, remaining, ended, on_sale: !!x.active && !ended && remaining !== 0 };
  });
}
const publicType = x => ({ id: x.id, name: x.name, description: x.description, perks: String(x.perks || '').split('|').filter(Boolean), price_cents: x.price_cents, max_per_order: x.max_per_order || 10, badge: x.badge, sales_end: x.sales_end, ended: x.ended, on_sale: x.on_sale, sold_out: x.remaining === 0 }); // counts stay private: the public page never learns how many are sold or left
const publicEvent = e => e && ({ id: e.id, slug: e.slug, name: e.name, tagline: e.tagline, about: e.about, starts_at: e.starts_at, ends_at: e.ends_at, venue: e.venue, address: e.address, city: e.city, image: e.image, gallery: (() => { try { return JSON.parse(e.gallery || '[]'); } catch { return []; } })(), fee_cents: e.fee_cents || 0, status: e.status });

async function promoFor(env, code, subtotal) {
  code = s(code, 40).toUpperCase();
  if (!code) return null;
  const p = await env.DB.prepare('SELECT * FROM tix_promos WHERE code = ? AND active = 1').bind(code).first();
  if (!p || (p.expires && p.expires < now()) || (p.max_uses != null && p.used >= p.max_uses)) return { error: 'That code isn’t valid.' };
  const off = Math.min(subtotal, p.amount_off_cents || Math.round(subtotal * (p.pct_off || 0) / 100));
  return { code, off, label: p.pct_off ? `${p.pct_off}% off` : `$${(p.amount_off_cents / 100).toFixed(2)} off` };
}

/* ---------------- Public ---------------- */
export async function event({ request, env }) {
  const u = new URL(request.url);
  const want = u.searchParams.get('e');
  const e = want
    ? await env.DB.prepare("SELECT * FROM tix_events WHERE (id = ? OR slug = ?) AND COALESCE(archived,0) = 0 AND status != 'draft'").bind(want, want).first()
    : await env.DB.prepare("SELECT * FROM tix_events WHERE COALESCE(archived,0) = 0 AND status IN ('on_sale','sold_out','paused') AND COALESCE(ends_at, starts_at) > ? ORDER BY starts_at LIMIT 1").bind(now()).first();
  if (!e) return json({ error: 'No upcoming show yet.' }, 404);
  const types = await typesWithStock(env, e.id);
  const offers = await env.DB.prepare('SELECT COUNT(*) n FROM tix_offers WHERE active = 1 AND (event_id = ? OR event_id IS NULL) AND id NOT IN (SELECT l.offer_id FROM biz_offer_links l JOIN biz_accounts a ON a.id = l.account_id WHERE a.status != \'active\' OR (a.ends_on IS NOT NULL AND a.ends_on < date(\'now\', \'-5 hours\')))').bind(e.id).first();
  return json({ event: publicEvent(e), types: types.filter(x => x.active).map(publicType), perks: offers ? offers.n : 0, pay: payMode(env, request), stripe_pk: env.STRIPE_PUBLISHABLE_KEY || null });
}

export async function promo({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const r = await promoFor(env, p.code, Math.max(0, parseInt(p.subtotal) || 0));
  if (!r || r.error) return json({ error: (r && r.error) || 'Enter a code.' }, 400);
  return json(r);
}

export async function checkout({ request, env }) {
  const p = await request.json().catch(() => ({}));
  if (p.website) return json({ error: 'Something went wrong.' }, 400);
  const mode = payMode(env, request);
  const e = await getEvent(env, s(p.event_id, 80));
  if (!e || e.status !== 'on_sale') return json({ error: 'Tickets for this show aren’t on sale right now.' }, 400);
  const name = s(p.name, 120), email = clean(p.email), phone = s(p.phone, 40);
  if (name.length < 2 || !EMAIL_RE.test(email)) return json({ error: 'Add your name and a valid email. Your tickets are sent there.' }, 400);

  const stock = await typesWithStock(env, e.id);
  const items = [];
  for (const it of Array.isArray(p.items) ? p.items : []) {
    const qty = Math.max(0, Math.min(50, parseInt(it.qty) || 0));
    if (!qty) continue;
    const t = stock.find(x => x.id === it.type_id);
    if (!t || !t.on_sale) return json({ error: `${t ? t.name : 'That ticket'} isn’t available anymore.` }, 409);
    if (qty > (t.max_per_order || 10)) return json({ error: `You can buy up to ${t.max_per_order} ${t.name} tickets per order.` }, 400);
    if (t.remaining != null && qty > t.remaining) return json({ error: t.remaining ? `Not enough ${t.name} tickets left for that many. Try fewer.` : `${t.name} is sold out.` }, 409);
    items.push({ type_id: t.id, name: t.name, qty, price_cents: t.price_cents });
  }
  if (!items.length) return json({ error: 'Pick at least one ticket.' }, 400);
  const qty = items.reduce((a, x) => a + x.qty, 0);
  const subtotal = items.reduce((a, x) => a + x.qty * x.price_cents, 0);
  const pr = await promoFor(env, p.promo, subtotal);
  if (pr && pr.error) return json({ error: pr.error }, 400);
  const discount = pr ? pr.off : 0;
  const fee = subtotal - discount > 0 ? (e.fee_cents || 0) * qty : 0;
  const total = subtotal - discount + fee;
  // Free tickets (e.g. comps or 100% codes) never need Stripe; paid ones do.
  if (total > 0 && mode === 'off') return json({ error: 'VIP sales open soon. Follow @thetorqevents for the drop.' }, 503);
  const origin = new URL(request.url).origin;
  const order = { id: 'ord_' + rid(14), key: rid(24), event_id: e.id, email, name, phone, items: JSON.stringify(items), qty, subtotal_cents: subtotal, fee_cents: fee, discount_cents: discount, total_cents: total, promo: pr ? pr.code : null, status: 'pending', source: 'web', marketing: p.marketing ? 1 : 0, demo: mode === 'demo' ? 1 : 0, origin, created_at: now() };
  const cols = Object.keys(order);
  await env.DB.prepare(`INSERT INTO tix_orders (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...cols.map(k => order[k])).run();
  const done = `${origin}/order/${order.id}?k=${order.key}`;

  if (total === 0) { await fulfill(env, order.id, {}); return json({ url: done }); }
  if (mode === 'demo') return json({ demo: true, order_id: order.id, key: order.key, total_cents: total, url: done });

  try {
    const line_items = items.map(x => ({ quantity: x.qty, price_data: { currency: 'usd', unit_amount: x.price_cents, product_data: { name: `${x.name} · ${e.name}`, description: `${fmtWhen(e)} · ${e.venue}` } } }));
    if (fee) line_items.push({ quantity: 1, price_data: { currency: 'usd', unit_amount: fee, product_data: { name: 'Service fee' } } });
    const params = {
      mode: 'payment', success_url: done, cancel_url: `${storeUrl(origin)}?back=1`, customer_email: email, client_reference_id: order.id,
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60 + 30, line_items,
      metadata: { order_id: order.id, event: e.name }, payment_intent_data: { description: `${e.name} tickets (${qty})`, metadata: { order_id: order.id }, statement_descriptor_suffix: 'TICKETS' }, // card statements read like “TORQEVENTS* TICKETS”, so buyers recognize the charge
      custom_text: { submit: { message: 'Your QR tickets are emailed the moment payment goes through.' } },
      adaptive_pricing: { enabled: false }, // always charge in US dollars
      branding_settings: { background_color: '#0b0a09', button_color: '#e2222c', border_style: 'rounded', display_name: 'TorqEvents' }, // dark, on-brand payment form
    };
    if (discount) {
      const c = await stripe(env, 'coupons', { amount_off: discount, currency: 'usd', duration: 'once', max_redemptions: 1, name: `Code ${pr.code}` });
      params.discounts = [{ coupon: c.id }];
    }
    // On-site checkout: Stripe's payment form is embedded in our checkout sheet, so buyers never leave the page.
    const embedded = !!(p.embedded && env.STRIPE_PUBLISHABLE_KEY);
    if (embedded) { delete params.success_url; delete params.cancel_url; params.return_url = done; params.ui_mode = 'embedded_page'; }
    let sess;
    try { sess = await stripe(env, 'checkout/sessions', params); }
    catch (x) {
      if (/adaptive_pricing|branding_settings|statement_descriptor/i.test(x.message)) { delete params.adaptive_pricing; delete params.branding_settings; delete params.payment_intent_data.statement_descriptor_suffix; sess = await stripe(env, 'checkout/sessions', params); }
      else if (embedded && /ui_mode/i.test(x.message)) { params.ui_mode = 'embedded'; sess = await stripe(env, 'checkout/sessions', params); }
      else throw x;
    }
    await env.DB.prepare('UPDATE tix_orders SET stripe_session = ? WHERE id = ?').bind(sess.id, order.id).run();
    return embedded ? json({ client_secret: sess.client_secret, order_id: order.id, key: order.key, total_cents: total, url: done }) : json({ url: sess.url });
  } catch (x) {
    await env.DB.prepare("UPDATE tix_orders SET status = 'canceled', note = ? WHERE id = ?").bind(String(x.message).slice(0, 300), order.id).run();
    return json({ error: 'Checkout couldn’t start. Please try again in a moment.' }, 502);
  }
}

// Preview-only test payment (no Stripe key and not on torqevents.com).
export async function demoPay({ request, env, ctx }) {
  if (payMode(env, request) !== 'demo') return json({ error: 'Not available' }, 404);
  const p = await request.json().catch(() => ({}));
  const o = await env.DB.prepare('SELECT id, key FROM tix_orders WHERE id = ? AND demo = 1').bind(s(p.order_id, 40)).first();
  if (!o || o.key !== p.key) return json({ error: 'Order not found' }, 404);
  await fulfill(env, o.id, { ctx });
  return json({ ok: true });
}

export async function stripeHook({ request, env, ctx }) {
  const body = await request.text();
  if (!(await verifyStripe(env, body, request.headers.get('stripe-signature')))) return json({ error: 'Bad signature' }, 400);
  const ev = JSON.parse(body), o = ev.data && ev.data.object || {};
  // Sponsor invoices (TORQ Business) use the same Stripe account; they're marked with metadata.kind = 'invoice'.
  if (o.metadata && o.metadata.kind === 'invoice') {
    if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') await invoices.stripePaid(env, o);
    return json({ received: true });
  }
  const orderId = o.client_reference_id || (o.metadata && o.metadata.order_id);
  if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
    if (orderId && o.payment_status === 'paid') await fulfill(env, orderId, { pi: o.payment_intent, ctx });
  } else if (ev.type === 'checkout.session.expired') {
    if (orderId) await env.DB.prepare("UPDATE tix_orders SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(orderId).run();
  } else if (ev.type === 'charge.refunded') {
    const pi = o.payment_intent;
    if (pi && o.refunded) await markRefunded(env, pi);
  }
  return json({ received: true });
}

async function markRefunded(env, pi) {
  const ord = await env.DB.prepare("SELECT * FROM tix_orders WHERE stripe_pi = ? AND status = 'paid'").bind(pi).first();
  if (!ord) return;
  const stmts = [env.DB.prepare("UPDATE tix_orders SET status = 'refunded', refunded_at = ? WHERE id = ?").bind(now(), ord.id),
    env.DB.prepare("UPDATE tix_tickets SET status = 'void' WHERE order_id = ?").bind(ord.id)];
  for (const it of JSON.parse(ord.items || '[]')) stmts.push(env.DB.prepare('UPDATE tix_types SET sold = MAX(0, sold - ?) WHERE id = ?').bind(it.qty, it.type_id));
  await env.DB.batch(stmts);
  await sendRefundEmail(env, ord.id).catch(() => {});
}

// Marks an order paid exactly once, issues its tickets and emails them.
export async function fulfill(env, orderId, { pi, ctx } = {}) {
  const claim = await env.DB.prepare("UPDATE tix_orders SET status = 'paid', paid_at = ?, stripe_pi = COALESCE(?, stripe_pi) WHERE id = ? AND status IN ('pending','expired')").bind(now(), pi || null, orderId).run();
  if (!claim.meta.changes) return false;
  const ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(orderId).first();
  const stmts = [];
  for (const it of JSON.parse(ord.items || '[]')) {
    for (let i = 0; i < it.qty; i++) stmts.push(env.DB.prepare('INSERT INTO tix_tickets (id, token, order_id, event_id, type_id, type_name, holder, created_at) VALUES (?,?,?,?,?,?,?,?)').bind('tk_' + rid(12), rid(20), ord.id, ord.event_id, it.type_id, it.name, ord.name, now()));
    stmts.push(env.DB.prepare('UPDATE tix_types SET sold = sold + ? WHERE id = ?').bind(it.qty, it.type_id));
  }
  if (ord.promo) stmts.push(env.DB.prepare('UPDATE tix_promos SET used = used + 1 WHERE code = ?').bind(ord.promo));
  if (ord.marketing) stmts.push(env.DB.prepare("INSERT INTO subscribers (email, list, name, tags, source) VALUES (?,'customers',?,?,?) ON CONFLICT(email, list) DO UPDATE SET name = COALESCE(NULLIF(excluded.name,''), subscribers.name)").bind(ord.email, ord.name, 'ticket buyer', 'tickets'));
  await env.DB.batch(stmts);
  const job = sendOrderEmail(env, ord.id, 'confirmation').catch(() => {});
  if (ctx) ctx.waitUntil(job); else await job;
  return true;
}

async function orderBundle(env, ord) {
  const e = await getEvent(env, ord.event_id);
  const tickets = (await env.DB.prepare('SELECT id, token, type_name, holder, status, checked_in_at FROM tix_tickets WHERE order_id = ? ORDER BY type_name, id').bind(ord.id).all()).results || [];
  const offers = (await env.DB.prepare('SELECT id, sponsor, title, details, code, url, logo, cta FROM tix_offers WHERE active = 1 AND (event_id = ? OR event_id IS NULL) AND id NOT IN (SELECT l.offer_id FROM biz_offer_links l JOIN biz_accounts a ON a.id = l.account_id WHERE a.status != \'active\' OR (a.ends_on IS NOT NULL AND a.ends_on < date(\'now\', \'-5 hours\'))) ORDER BY sort, created_at').bind(ord.event_id).all()).results || [];
  return { e, tickets, offers };
}

export async function getOrder({ request, env, ctx }) {
  const u = new URL(request.url);
  let ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(s(u.searchParams.get('id'), 40)).first();
  if (!ord || ord.key !== u.searchParams.get('k')) return json({ error: 'We couldn’t find that order.' }, 404);
  // Webhook not in yet? Ask Stripe directly so buyers never wait on a blank page.
  if (ord.status === 'pending' && ord.stripe_session && env.STRIPE_SECRET_KEY) {
    try {
      const sess = await stripe(env, `checkout/sessions/${ord.stripe_session}`, null, 'GET');
      if (sess.payment_status === 'paid') { await fulfill(env, ord.id, { pi: sess.payment_intent, ctx }); ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(ord.id).first(); }
    } catch {}
  }
  const { e, tickets, offers } = await orderBundle(env, ord);
  return json({
    order: { id: ord.id, name: ord.name, email: ord.email, status: ord.status, qty: ord.qty, subtotal_cents: ord.subtotal_cents, fee_cents: ord.fee_cents, discount_cents: ord.discount_cents, total_cents: ord.total_cents, items: JSON.parse(ord.items || '[]'), paid_at: ord.paid_at, demo: !!ord.demo },
    event: publicEvent(e), tickets: ord.status === 'paid' ? tickets.map(t => ({ ...t, code: shortCode(t.token), url: ticketUrl(env, ord, t.token) })) : [], offers: ord.status === 'paid' ? offers : [],
  });
}

export async function getTicket({ request, env }) {
  const t = await env.DB.prepare('SELECT t.*, o.name AS buyer, o.status AS order_status, o.origin, o.event_id AS ev FROM tix_tickets t JOIN tix_orders o ON o.id = t.order_id WHERE t.token = ?').bind(s(new URL(request.url).searchParams.get('t'), 40)).first();
  if (!t) return json({ error: 'Ticket not found.' }, 404);
  const e = await getEvent(env, t.event_id);
  const offers = (await env.DB.prepare('SELECT id, sponsor, title, details, code, url, logo, cta FROM tix_offers WHERE active = 1 AND (event_id = ? OR event_id IS NULL) AND id NOT IN (SELECT l.offer_id FROM biz_offer_links l JOIN biz_accounts a ON a.id = l.account_id WHERE a.status != \'active\' OR (a.ends_on IS NOT NULL AND a.ends_on < date(\'now\', \'-5 hours\'))) ORDER BY sort').bind(t.event_id).all()).results || [];
  return json({ ticket: { type_name: t.type_name, holder: t.holder, status: t.order_status === 'refunded' ? 'void' : t.status, checked_in_at: t.checked_in_at, code: shortCode(t.token), token: t.token, url: ticketUrl(env, { origin: t.origin }, t.token), order_id: t.order_id }, event: publicEvent(e), offers });
}

export async function offerTrack({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const col = { view: 'views', click: 'clicks', claim: 'claims' }[p.action];
  if (!col) return json({ ok: false }, 400);
  const ids = (Array.isArray(p.ids) ? p.ids : [p.id]).map(x => s(x, 40)).filter(Boolean).slice(0, 30);
  if (col === 'claims' && p.order_id) {
    const r = await env.DB.prepare('INSERT OR IGNORE INTO tix_offer_claims (offer_id, order_id, created_at) VALUES (?,?,?)').bind(ids[0], s(p.order_id, 40), now()).run();
    if (!r.meta.changes) return json({ ok: true });
  }
  if (ids.length) await env.DB.batch(ids.map(id => env.DB.prepare(`UPDATE tix_offers SET ${col} = ${col} + 1 WHERE id = ?`).bind(id)));
  return json({ ok: true });
}

// "Find my tickets": always answers the same way so it can't be used to check who bought.
// mode 'code' (default on the site): emails a 6-digit code; the tickets then show on screen after /verify.
// mode 'email': emails the tickets themselves.
const sha = async x => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x)))].map(b => b.toString(16).padStart(2, '0')).join('');
export async function find({ request, env, ctx }) {
  const p = await request.json().catch(() => ({}));
  const email = clean(p.email);
  if (EMAIL_RE.test(email)) {
    const rows = (await env.DB.prepare("SELECT id FROM tix_orders WHERE email = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 10").bind(email).all()).results || [];
    const kind = p.mode === 'code' ? 'code' : 'find';
    const recent = await env.DB.prepare('SELECT sent_at FROM tix_mail WHERE ref = ? AND kind = ?').bind(email, kind).first();
    if (rows.length && !(recent && Date.now() - Date.parse(recent.sent_at) < (kind === 'code' ? 45e3 : 5 * 60e3))) {
      await env.DB.prepare('INSERT OR REPLACE INTO tix_mail (ref, kind, sent_at) VALUES (?, ?, ?)').bind(email, kind, now()).run();
      if (kind === 'code') {
        const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
        await env.DB.prepare('INSERT OR REPLACE INTO tix_codes (email, code_hash, expires_at, tries) VALUES (?,?,?,0)').bind(email, await sha(email + ':' + code), new Date(Date.now() + 15 * 60e3).toISOString()).run();
        ctx.waitUntil(sendCodeEmail(env, email, code).catch(() => {}));
      } else {
        ctx.waitUntil(Promise.all(rows.map(r => sendOrderEmail(env, r.id, 'resend').catch(() => {}))));
      }
    }
  }
  return json({ ok: true });
}

// Code from the email -> the person's orders, so their tickets show on screen.
export async function verify({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const email = clean(p.email), code = String(p.code || '').replace(/\D/g, '');
  const bad = () => json({ error: 'That code is wrong or has expired. Request a new one.' }, 400);
  if (!EMAIL_RE.test(email) || code.length !== 6) return bad();
  const row = await env.DB.prepare('SELECT * FROM tix_codes WHERE email = ?').bind(email).first();
  if (!row || Date.parse(row.expires_at) < Date.now() || row.tries >= 5) return bad();
  if (row.code_hash !== await sha(email + ':' + code)) { await env.DB.prepare('UPDATE tix_codes SET tries = tries + 1 WHERE email = ?').bind(email).run(); return bad(); }
  await env.DB.prepare('DELETE FROM tix_codes WHERE email = ?').bind(email).run();
  const orders = (await env.DB.prepare(`SELECT o.id, o.key, o.qty, o.paid_at, e.name, e.starts_at, e.venue FROM tix_orders o JOIN tix_events e ON e.id = o.event_id
    WHERE o.email = ? AND o.status = 'paid' ORDER BY e.starts_at DESC LIMIT 20`).bind(email).all()).results || [];
  return json({ orders: orders.map(o => ({ id: o.id, k: o.key, qty: o.qty, event: o.name, starts_at: o.starts_at, venue: o.venue, upcoming: Date.parse(o.starts_at) > Date.now() - 864e5 })) });
}

/* ---------------- Team ---------------- */
const deny = () => json({ error: 'Please sign in to the TORQ portal again.' }, 401);

export async function scan({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return deny();
  const p = await request.json().catch(() => ({}));
  let code = s(p.code, 300);
  const m = code.match(/\/t\/([A-Za-z0-9]{10,40})/);
  if (m) code = m[1];
  code = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  let t = null;
  if (code.length >= 10) t = await env.DB.prepare('SELECT * FROM tix_tickets WHERE token = ?').bind(code).first();
  else if (code.length === 6) {
    const rows = (await env.DB.prepare('SELECT * FROM tix_tickets WHERE substr(token, -6) = ? AND (? = \'\' OR event_id = ?)').bind(code, s(p.event_id, 80), s(p.event_id, 80)).all()).results || [];
    if (rows.length === 1) t = rows[0];
  }
  const log = (result, tk) => env.DB.prepare('INSERT INTO tix_scans (ticket_id, code, result, by_name, at) VALUES (?,?,?,?,?)').bind(tk ? tk.id : null, code.slice(0, 40), result, me.name, now()).run();
  if (!t) { await log('invalid'); return json({ result: 'invalid', message: 'Not a TORQ ticket' }); }
  const ord = await env.DB.prepare('SELECT name, email, status, qty, demo FROM tix_orders WHERE id = ?').bind(t.order_id).first();
  const info = { holder: t.holder, type: t.type_name, code: shortCode(t.token), order_qty: ord && ord.qty, checked_in_at: t.checked_in_at, checked_in_by: t.checked_in_by, demo: !!(ord && ord.demo) };
  if (p.event_id && t.event_id !== p.event_id) { await log('wrong_event', t); return json({ result: 'wrong_event', message: 'Ticket is for a different show', ...info }); }
  if (t.status === 'void' || (ord && ord.status !== 'paid')) { await log('void', t); return json({ result: 'void', message: 'Refunded / void ticket', ...info }); }
  if (p.undo) {
    await env.DB.prepare('UPDATE tix_tickets SET checked_in_at = NULL, checked_in_by = NULL WHERE id = ?').bind(t.id).run();
    await log('undo', t);
    return json({ result: 'undone', ...info, checked_in_at: null });
  }
  const r = await env.DB.prepare('UPDATE tix_tickets SET checked_in_at = ?, checked_in_by = ? WHERE id = ? AND checked_in_at IS NULL').bind(now(), me.name, t.id).run();
  if (!r.meta.changes) { await log('already', t); return json({ result: 'already', message: 'Already checked in', ...info }); }
  await log('ok', t);
  const left = await env.DB.prepare("SELECT COUNT(*) n FROM tix_tickets WHERE order_id = ? AND checked_in_at IS NULL AND status = 'valid'").bind(t.order_id).first();
  return json({ result: 'ok', message: 'Valid · checked in', ...info, checked_in_at: now(), checked_in_by: me.name, group_left: left ? left.n : 0 });
}

export async function stats({ request, env }) {
  if (!(await requireTeam(request, env))) return deny();
  const u = new URL(request.url);
  const events = (await env.DB.prepare('SELECT * FROM tix_events ORDER BY starts_at DESC').all()).results || [];
  const e = events.find(x => x.id === u.searchParams.get('e')) || (await getEvent(env)) || events[0];
  if (!e) return json({ events: [], event: null });
  const demo = u.searchParams.get('demo') === '1' ? 1 : 0; // live numbers exclude preview test orders
  const W = `event_id = ? AND (demo = 0 OR ? = 1)`;
  const totals = await env.DB.prepare(`SELECT COUNT(*) orders, COALESCE(SUM(qty),0) tickets, COALESCE(SUM(total_cents),0) gross, COALESCE(SUM(fee_cents),0) fees, COALESCE(SUM(discount_cents),0) discounts FROM tix_orders WHERE ${W} AND status = 'paid'`).bind(e.id, demo).first();
  const refunds = await env.DB.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) amt FROM tix_orders WHERE ${W} AND status = 'refunded'`).bind(e.id, demo).first();
  const pending = await env.DB.prepare(`SELECT COUNT(*) n FROM tix_orders WHERE ${W} AND status IN ('pending','expired') AND created_at > ?`).bind(e.id, demo, new Date(Date.now() - 7 * 864e5).toISOString()).first();
  const daily = (await env.DB.prepare(`SELECT substr(datetime(paid_at, '-5 hours'),1,10) d, SUM(qty) tickets, SUM(total_cents) gross, COUNT(*) orders FROM tix_orders WHERE ${W} AND status = 'paid' GROUP BY d ORDER BY d`).bind(e.id, demo).all()).results || [];
  const types = await typesWithStock(env, e.id);
  const ck = (await env.DB.prepare(`SELECT t.type_id, COUNT(*) n, SUM(CASE WHEN t.checked_in_at IS NOT NULL THEN 1 ELSE 0 END) inn FROM tix_tickets t JOIN tix_orders o ON o.id = t.order_id WHERE t.event_id = ? AND t.status = 'valid' AND o.status = 'paid' AND (o.demo = 0 OR ? = 1) GROUP BY t.type_id`).bind(e.id, demo).all()).results || [];
  const byType = types.map(x => { const c = ck.find(y => y.type_id === x.id) || {}; return { id: x.id, name: x.name, price_cents: x.price_cents, capacity: x.capacity, sold: c.n || 0, checked_in: c.inn || 0, held: x.held, active: x.active }; });
  const hourly = (await env.DB.prepare(`SELECT substr(datetime(t.checked_in_at, '-5 hours'),12,2) h, COUNT(*) n FROM tix_tickets t JOIN tix_orders o ON o.id = t.order_id WHERE t.event_id = ? AND t.checked_in_at IS NOT NULL AND (o.demo = 0 OR ? = 1) GROUP BY h ORDER BY h`).bind(e.id, demo).all()).results || [];
  const offers = (await env.DB.prepare('SELECT id, sponsor, title, views, clicks, claims, active, sample FROM tix_offers WHERE event_id = ? OR event_id IS NULL ORDER BY sort').bind(e.id).all()).results || [];
  const recent = (await env.DB.prepare(`SELECT id, name, email, qty, total_cents, status, source, paid_at, created_at, items, demo FROM tix_orders WHERE ${W} AND status IN ('paid','refunded') ORDER BY COALESCE(paid_at, created_at) DESC LIMIT 8`).bind(e.id, demo).all()).results || [];
  const sources = (await env.DB.prepare(`SELECT source, COUNT(*) orders, SUM(qty) tickets FROM tix_orders WHERE ${W} AND status = 'paid' GROUP BY source`).bind(e.id, demo).all()).results || [];
  const promos = (await env.DB.prepare(`SELECT p.code, p.pct_off, p.amount_off_cents, p.max_uses, p.active, p.note, COUNT(o.id) orders, COALESCE(SUM(o.qty),0) tickets, COALESCE(SUM(o.total_cents),0) gross, COALESCE(SUM(o.discount_cents),0) discount FROM tix_promos p LEFT JOIN tix_orders o ON o.promo = p.code AND o.event_id = ? AND o.status = 'paid' AND (o.demo = 0 OR ? = 1) GROUP BY p.code ORDER BY orders DESC, p.code`).bind(e.id, demo).all()).results || [];
  const mail = (await env.DB.prepare("SELECT kind, COUNT(*) n FROM tix_mail m JOIN tix_orders o ON o.id = m.ref WHERE o.event_id = ? GROUP BY kind").bind(e.id).all()).results || [];
  return json({ events: events.map(publicEvent), event: { ...publicEvent(e) }, totals, refunds, pending: pending.n, daily, byType, hourly, offers, recent, sources, mail, promos, pay: payMode(env, request), webhook: !!env.STRIPE_WEBHOOK_SECRET });
}

export async function orders({ request, env }) {
  if (!(await requireTeam(request, env))) return deny();
  const u = new URL(request.url);
  const q = `%${s(u.searchParams.get('q'), 80).toLowerCase()}%`;
  const rows = (await env.DB.prepare(`SELECT o.*, (SELECT COUNT(*) FROM tix_tickets t WHERE t.order_id = o.id AND t.checked_in_at IS NOT NULL) checked_in FROM tix_orders o WHERE o.event_id = ? AND o.status != 'canceled' AND (lower(o.name) LIKE ? OR lower(o.email) LIKE ? OR lower(o.id) LIKE ? OR o.phone LIKE ?) ORDER BY o.created_at DESC LIMIT 1000`).bind(s(u.searchParams.get('e'), 80), q, q, q, q).all()).results || [];
  return json({ rows: rows.map(r => ({ ...r, key: undefined })) });
}

export async function orderTickets({ request, env }) {
  if (!(await requireTeam(request, env))) return deny();
  const id = s(new URL(request.url).searchParams.get('id'), 40);
  const ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(id).first();
  if (!ord) return json({ error: 'Not found' }, 404);
  const rows = (await env.DB.prepare('SELECT * FROM tix_tickets WHERE order_id = ? ORDER BY type_name').bind(id).all()).results || [];
  const mail = (await env.DB.prepare('SELECT kind, sent_at FROM tix_mail WHERE ref = ? ORDER BY sent_at').bind(id).all()).results || [];
  return json({ tickets: rows.map(t => ({ ...t, code: shortCode(t.token), url: ticketUrl(env, ord, t.token) })), mail, link: `${ord.origin || env.TICKETS_URL}/order/${ord.id}?k=${ord.key}` });
}

export async function action({ request, env, ctx }) {
  const me = await requireTeam(request, env);
  if (!me) return deny();
  const p = await request.json().catch(() => ({}));
  const ord = p.order_id ? await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(s(p.order_id, 40)).first() : null;
  if (p.do === 'resend') {
    if (!ord || ord.status !== 'paid') return json({ error: 'Only paid orders can be re-sent.' }, 400);
    if (p.email && EMAIL_RE.test(clean(p.email))) await env.DB.prepare('UPDATE tix_orders SET email = ? WHERE id = ?').bind(clean(p.email), ord.id).run();
    await sendOrderEmail(env, ord.id, 'resend');
    return json({ ok: true });
  }
  if (p.do === 'refund') {
    if (!me.admin) return json({ error: 'Only admins can refund.' }, 403);
    if (!ord || ord.status !== 'paid') return json({ error: 'Only paid orders can be refunded.' }, 400);
    if (ord.stripe_pi && env.STRIPE_SECRET_KEY && ord.total_cents > 0) {
      try { await stripe(env, 'refunds', { payment_intent: ord.stripe_pi, metadata: { order_id: ord.id, by: me.name } }); } catch (x) { return json({ error: x.message }, 502); }
    }
    await markRefunded(env, ord.stripe_pi || '__none__');
    if (!ord.stripe_pi) {
      const stmts = [env.DB.prepare("UPDATE tix_orders SET status = 'refunded', refunded_at = ? WHERE id = ?").bind(now(), ord.id), env.DB.prepare("UPDATE tix_tickets SET status = 'void' WHERE order_id = ?").bind(ord.id)];
      for (const it of JSON.parse(ord.items || '[]')) stmts.push(env.DB.prepare('UPDATE tix_types SET sold = MAX(0, sold - ?) WHERE id = ?').bind(it.qty, it.type_id));
      await env.DB.batch(stmts);
      await sendRefundEmail(env, ord.id).catch(() => {});
    }
    await env.DB.prepare('UPDATE tix_orders SET note = ? WHERE id = ?').bind(`Refunded by ${me.name}`, ord.id).run();
    return json({ ok: true });
  }
  if (p.do === 'comp') {
    // Free tickets for sponsors, VIP guests, giveaways. Counted separately as "comp".
    const e = await getEvent(env, s(p.event_id, 80));
    const t = e && await env.DB.prepare('SELECT * FROM tix_types WHERE id = ? AND event_id = ?').bind(s(p.type_id, 40), e.id).first();
    const qty = Math.max(1, Math.min(20, parseInt(p.qty) || 1)), email = clean(p.email), name = s(p.name, 120);
    if (!t || !EMAIL_RE.test(email) || !name) return json({ error: 'Pick a ticket type and add a name and email.' }, 400);
    const id = 'ord_' + rid(14);
    await env.DB.prepare("INSERT INTO tix_orders (id, key, event_id, email, name, items, qty, total_cents, status, source, origin, created_at, note) VALUES (?,?,?,?,?,?,?,0,'pending','comp',?,?,?)")
      .bind(id, rid(24), e.id, email, name, JSON.stringify([{ type_id: t.id, name: t.name, qty, price_cents: 0 }]), qty, env.TICKETS_URL || new URL(request.url).origin, now(), `Comp by ${me.name}${p.note ? ': ' + s(p.note, 200) : ''}`).run();
    await fulfill(env, id, { ctx });
    return json({ ok: true, id });
  }
  return json({ error: 'Unknown action' }, 400);
}

// Setup: event details, ticket types, sponsor offers and promo codes.
export async function setup({ request, env }) {
  const me = await requireTeam(request, env);
  if (!me) return deny();
  if (request.method === 'GET') {
    const e = s(new URL(request.url).searchParams.get('e'), 80);
    const [events, types, offers, promos] = await Promise.all([
      env.DB.prepare('SELECT * FROM tix_events ORDER BY starts_at DESC').all(),
      env.DB.prepare('SELECT * FROM tix_types WHERE event_id = ? ORDER BY sort').bind(e).all(),
      env.DB.prepare('SELECT * FROM tix_offers WHERE event_id = ? OR event_id IS NULL ORDER BY sort, created_at').bind(e).all(),
      env.DB.prepare('SELECT * FROM tix_promos ORDER BY code').all(),
    ]);
    return json({ events: events.results, types: types.results, offers: offers.results, promos: promos.results, admin: me.admin });
  }
  if (!me.admin) return json({ error: 'Only admins can change ticket setup.' }, 403);
  const p = await request.json().catch(() => ({}));
  const r = p.row || {};
  const num = (v, d = null) => v === '' || v == null ? d : Math.round(Number(v));
  if (p.kind === 'event') {
    const id = r.id || 'evt_' + rid(10);
    await env.DB.prepare(`INSERT INTO tix_events (id, slug, name, tagline, about, starts_at, ends_at, venue, address, city, image, gallery, fee_cents, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, name=excluded.name, tagline=excluded.tagline, about=excluded.about, starts_at=excluded.starts_at, ends_at=excluded.ends_at, venue=excluded.venue, address=excluded.address, city=excluded.city, image=excluded.image, gallery=excluded.gallery, fee_cents=excluded.fee_cents, status=excluded.status`)
      .bind(id, s(r.slug, 60) || id, s(r.name, 120), s(r.tagline, 200), s(r.about, 2000), s(r.starts_at, 40), s(r.ends_at, 40), s(r.venue, 120), s(r.address, 200), s(r.city, 120), s(r.image, 500), JSON.stringify((Array.isArray(r.gallery) ? r.gallery : []).map(u => s(u, 500)).filter(u => /^(https:\/\/|\/api\/img\/)/.test(u)).slice(0, 40)), num(r.fee_cents, 0), ['draft', 'on_sale', 'paused', 'sold_out', 'ended'].includes(r.status) ? r.status : 'draft').run();
    return json({ ok: true, id });
  }
  if (p.kind === 'type') {
    const id = r.id || 'tt_' + rid(10);
    await env.DB.prepare(`INSERT INTO tix_types (id, event_id, name, description, perks, price_cents, capacity, max_per_order, sales_end, badge, sort, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, perks=excluded.perks, price_cents=excluded.price_cents, capacity=excluded.capacity, max_per_order=excluded.max_per_order, sales_end=excluded.sales_end, badge=excluded.badge, sort=excluded.sort, active=excluded.active`)
      .bind(id, s(r.event_id, 80), s(r.name, 80), s(r.description, 300), s(r.perks, 1000), num(r.price_cents, 0), num(r.capacity), num(r.max_per_order, 10), s(r.sales_end, 40) || null, s(r.badge, 30) || null, num(r.sort, 0), r.active ? 1 : 0).run();
    return json({ ok: true, id });
  }
  if (p.kind === 'offer') {
    const id = r.id || 'of_' + rid(10);
    await env.DB.prepare(`INSERT INTO tix_offers (id, event_id, sponsor, title, details, code, url, logo, cta, active, sample, sort, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?)
      ON CONFLICT(id) DO UPDATE SET event_id=excluded.event_id, sponsor=excluded.sponsor, title=excluded.title, details=excluded.details, code=excluded.code, url=excluded.url, logo=excluded.logo, cta=excluded.cta, active=excluded.active, sample=0, sort=excluded.sort`)
      .bind(id, s(r.event_id, 80) || null, s(r.sponsor, 100), s(r.title, 140), s(r.details, 500), s(r.code, 40) || null, s(r.url, 500) || null, s(r.logo, 500) || null, s(r.cta, 30) || null, r.active ? 1 : 0, num(r.sort, 0), now()).run();
    return json({ ok: true, id });
  }
  if (p.kind === 'promo') {
    const code = s(r.code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!code) return json({ error: 'Add a code.' }, 400);
    await env.DB.prepare(`INSERT INTO tix_promos (code, pct_off, amount_off_cents, max_uses, active, expires, note) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(code) DO UPDATE SET pct_off=excluded.pct_off, amount_off_cents=excluded.amount_off_cents, max_uses=excluded.max_uses, active=excluded.active, expires=excluded.expires, note=excluded.note`)
      .bind(code, Math.max(0, Math.min(100, num(r.pct_off, 0))), num(r.amount_off_cents, 0), num(r.max_uses), r.active ? 1 : 0, s(r.expires, 40) || null, s(r.note, 200)).run();
    return json({ ok: true, id: code });
  }
  if (p.kind === 'delete') {
    if (p.table === 'offer') await env.DB.prepare('DELETE FROM tix_offers WHERE id = ?').bind(s(p.id, 40)).run();
    else if (p.table === 'promo') await env.DB.prepare('DELETE FROM tix_promos WHERE code = ?').bind(s(p.id, 40)).run();
    else if (p.table === 'type') {
      const t = await env.DB.prepare('SELECT sold FROM tix_types WHERE id = ?').bind(s(p.id, 40)).first();
      if (t && t.sold) return json({ error: 'This ticket type has sales. Turn it off instead.' }, 400);
      await env.DB.prepare('DELETE FROM tix_types WHERE id = ?').bind(s(p.id, 40)).run();
    } else return json({ error: 'Unknown' }, 400);
    return json({ ok: true });
  }
  return json({ error: 'Unknown' }, 400);
}

export const storeUrl = origin => /\/\/tickets?\./.test(origin) ? origin + '/' : origin + '/tickets';

export function fmtWhen(e) {
  if (!e || !e.starts_at) return '';
  const d = new Date(e.starts_at), o = { timeZone: 'America/New_York' };
  const t = x => x.toLocaleTimeString('en-US', { ...o, hour: 'numeric', minute: '2-digit' });
  return `${d.toLocaleDateString('en-US', { ...o, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · ${t(d)}${e.ends_at ? ' – ' + t(new Date(e.ends_at)) : ''}`;
}
