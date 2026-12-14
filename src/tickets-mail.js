// TORQ Tickets email automations. All emails use the branded TorqEvents template (lib/render.js).
//   confirmation  right after payment: QR tickets, receipt, unlocked sponsor perks
//   week          7 days before the show
//   day           the day before: QR tickets again + arrival tips
//   dayof         about 3 hours before doors
//   thanks        the day after: thank-you + sponsor perks still valid
//   abandoned     checkout started but not paid (once, 45 min later)
//   digest        monthly sales summary to the team (1st of the month, 9 AM Atlanta)
import { storeUrl } from './tickets.js';
import { buildMessage, sendBatch, logResults, suppressedSet } from './lib/server.js';

const now = () => new Date().toISOString();
const $ = c => '$' + (c / 100).toFixed(2);
const ET = { timeZone: 'America/New_York' };
const H = 3600e3;

export const ticketUrl = (env, ord, token) => `${(ord && ord.origin) || env.TICKETS_URL || 'https://tickets.torqevents.com'}/t/${token}`;
const originOf = (env, ord) => (ord && ord.origin) || env.TICKETS_URL || env.PORTAL_URL;
const short = t => String(t).slice(-6).toUpperCase();

function when(e) {
  const d = new Date(e.starts_at), t = x => x.toLocaleTimeString('en-US', { ...ET, hour: 'numeric', minute: '2-digit' });
  return { date: d.toLocaleDateString('en-US', { ...ET, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), time: `${t(d)}${e.ends_at ? ' – ' + t(new Date(e.ends_at)) : ''}` };
}
const maps = e => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([e.venue, e.address, e.city].filter(Boolean).join(', '))}`;

async function load(env, orderId) {
  const ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(orderId).first();
  if (!ord) return null;
  const e = await env.DB.prepare('SELECT * FROM tix_events WHERE id = ?').bind(ord.event_id).first();
  const tickets = (await env.DB.prepare("SELECT * FROM tix_tickets WHERE order_id = ? AND status = 'valid' ORDER BY type_name, id").bind(orderId).all()).results || [];
  const offers = (await env.DB.prepare('SELECT * FROM tix_offers WHERE active = 1 AND (event_id = ? OR event_id IS NULL) AND id NOT IN (SELECT l.offer_id FROM biz_offer_links l JOIN biz_accounts a ON a.id = l.account_id WHERE a.status != \'active\' OR (a.ends_on IS NOT NULL AND a.ends_on < date(\'now\', \'-5 hours\'))) ORDER BY sort').bind(ord.event_id).all()).results || [];
  return { ord, e, tickets, offers };
}

function qrBlock(env, ord, tickets) {
  const o = originOf(env, ord);
  return tickets.map((t, i) => {
    const url = ticketUrl(env, ord, t.token);
    return `**Ticket ${i + 1} of ${tickets.length} · ${t.type_name}**\n\n![QR ticket ${i + 1}](${o}/api/qr.png?d=${encodeURIComponent(url)})\n\nCode **${short(t.token)}** · [Open ticket](${url})\n`;
  }).join('\n');
}
function perksBlock(env, ord, offers, heading = 'Unlocked: sponsor perks') {
  if (!offers.length) return '';
  const link = `${originOf(env, ord)}/order/${ord.id}?k=${ord.key}#perks`;
  return `## ${heading}\nYour ticket unlocks offers from the brands that make TORQ happen:\n${offers.slice(0, 6).map(x => `- **${x.sponsor}:** ${x.title}${x.code ? ` · code **${x.code}**` : ''}`).join('\n')}\n\n[See all your perks](${link})\n`;
}
const firstName = n => String(n || '').trim().split(/\s+/)[0] || 'there';
const hasVip = tickets => tickets.some(t => /vip/i.test(t.type_name));

function compose(env, kind, { ord, e, tickets, offers }) {
  const w = when(e), n = tickets.length, s = n === 1 ? '' : 's';
  const ev = `::event | ${e.name} | ${w.date} | ${w.time} | ${[e.venue, e.city].filter(Boolean).join(', ')}`;
  const orderLink = `${originOf(env, ord)}/order/${ord.id}?k=${ord.key}`;
  const vip = hasVip(tickets) ? '- **VIP:** early entry starts at 11:30 AM. Check in at the TORQ booth for your lanyard.\n' : '';
  const site = originOf(env, ord).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const checkin = `## How to check in at the show\n1. When you get there, open this email, or go to **${site}**, tap **My tickets** and enter your email. Your tickets show up on screen.\n2. Show your QR code at the gate. Each person needs their own code, and we scan it to let you in.\n3. Bad signal? Screenshot your codes now, or tell the team your 6-character code${tickets[0] ? ` (like **${short(tickets[0].token)}**)` : ''}.${hasVip(tickets) ? '\n4. VIP: head to the TORQ booth from 11:30 AM to check in and get your lanyard.' : ''}\n`;
  const tips = `## Good to know\n${vip}- Each QR code lets one person in. Forward a ticket to a friend by sending them its link.\n- Screenshot your codes in case signal is weak at the venue.\n- Address: **${[e.address, e.city].filter(Boolean).join(', ')}** · [Directions](${maps(e)})\n- Questions? Just reply to this email.`;
  if (kind === 'confirmation' || kind === 'resend') {
    const items = JSON.parse(ord.items || '[]');
    const receipt = ord.source === 'comp' || (!ord.total_cents && !ord.discount_cents) ? (ord.source === 'comp' ? null : `- ${items.map(i => `${i.qty} × ${i.name}`).join(', ')} (free)`) ||  `- ${items.map(i => `${i.qty} × ${i.name}`).join(', ')} (complimentary)` :
      `${items.map(i => `- ${i.qty} × ${i.name}: ${$(i.qty * i.price_cents)}`).join('\n')}${ord.discount_cents ? `\n- Code ${ord.promo}: −${$(ord.discount_cents)}` : ''}${ord.fee_cents ? `\n- Service fee: ${$(ord.fee_cents)}` : ''}\n- **Total paid: ${$(ord.total_cents)}**`;
    return {
      subject: kind === 'resend' ? `Your tickets: ${e.name}` : `You're in! ${n} ticket${s} for ${e.name}`,
      body: `# You're in, ${firstName(ord.name)}.\nYour ${n} ticket${s} for **${e.name}** ${n === 1 ? 'is' : 'are'} confirmed. Show the QR code${s} below at the gate.\n\n${ev}\n\n## Your tickets\n${qrBlock(env, ord, tickets)}\n[View tickets on your phone](${orderLink})\n\n${checkin}\n${perksBlock(env, ord, offers)}\n## Order ${ord.id.replace('ord_', '#')}\n${receipt}\n\n${tips}`,
    };
  }
  if (kind === 'week') return {
    subject: `7 days until ${e.name}. Your tickets are ready`,
    body: `# One week out.\nHey ${firstName(ord.name)}, **${e.name}** is next ${new Date(e.starts_at).toLocaleDateString('en-US', { ...ET, weekday: 'long' })}. Your ${n} ticket${s} ${n === 1 ? 'is' : 'are'} ready.\n\n${ev}\n\n[Open my tickets](${orderLink})\n\n${checkin}\nBringing the crew? Send them to **${storeUrl(originOf(env, ord)).replace(/^https?:\/\//, '').replace(/\/$/, '')}** before tickets run out.\n\n${perksBlock(env, ord, offers, 'Your sponsor perks')}\n${tips}`,
  };
  if (kind === 'day') return {
    subject: `Tomorrow: ${e.name}. Your QR ticket${s} inside`,
    body: `# See you tomorrow.\n**${e.name}** is tomorrow, ${w.time} at ${e.venue}. Here ${n === 1 ? 'is your ticket' : `are your ${n} tickets`} so you have ${n === 1 ? 'it' : 'them'} ready at the gate.\n\n${ev}\n\n## Your tickets\n${qrBlock(env, ord, tickets)}\n\n${checkin}\n${tips}`,
  };
  if (kind === 'dayof') return {
    subject: `Today! ${e.name} starts at ${new Date(e.starts_at).toLocaleTimeString('en-US', { ...ET, hour: 'numeric', minute: '2-digit' })}`,
    body: `# It's show day.\nHave your QR code${s} open when you get to the gate. Turn your brightness up and the line moves faster.\n\n[Open my tickets](${orderLink})\n\n${ev}\n\n${checkin}\n${tips}`,
  };
  if (kind === 'thanks') return {
    subject: `Thanks for pulling up to ${e.name}`,
    body: `# Thank you, ${firstName(ord.name)}.\nYou helped make **${e.name}** what it was. Tag **@thetorqevents** in your photos and videos. We share our favorites.\n\n${perksBlock(env, ord, offers, 'Your perks are still live')}\n## What's next\nFollow **@thetorqevents** so you're first to know when the next show drops.\n\n[Follow @thetorqevents](https://instagram.com/thetorqevents)`,
  };
  return null;
}

async function deliver(env, ord, msg, kind, marketing = false) {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'No RESEND_API_KEY' };
  if (marketing && (await suppressedSet(env, [ord.email])).size) return { ok: false, error: 'unsubscribed' };
  const o = originOf(env, ord);
  const m = await buildMessage(env, { to: ord.email, subject: msg.subject, body: msg.body, data: { name: ord.name }, marketing, logoUrl: `${o}/email/logo.png` });
  const [r] = await sendBatch(env, [m]);
  await logResults(env, [{ sent_by: 'auto', to: ord.email, subject: m.subject, template: 'tickets_' + kind, category: 'Tickets', record_ref: 'order:' + ord.id, status: r.ok ? 'sent' : 'failed', resend_id: r.id, error: r.error }]).catch(() => {});
  return r;
}

export async function sendOrderEmail(env, orderId, kind) {
  if (!env.RESEND_API_KEY) return { ok: false, error: 'No RESEND_API_KEY' };
  const b = await load(env, orderId);
  if (!b || b.ord.status !== 'paid' || !b.tickets.length) return { ok: false };
  const msg = compose(env, kind, b);
  if (!msg) return { ok: false };
  if (kind !== 'resend') {
    const c = await env.DB.prepare('INSERT OR IGNORE INTO tix_mail (ref, kind, sent_at) VALUES (?,?,?)').bind(orderId, kind, now()).run();
    if (!c.meta.changes) return { ok: true, skipped: true };
  } else await env.DB.prepare('INSERT OR REPLACE INTO tix_mail (ref, kind, sent_at) VALUES (?,?,?)').bind(orderId, 'resend', now()).run();
  return deliver(env, b.ord, msg, kind, kind === 'thanks');
}

// Refund (or voided comp) confirmation. Sent once per order.
// One-time code so someone can see their tickets on the site.
export async function sendCodeEmail(env, email, code) {
  const o = env.TICKETS_URL || 'https://tickets.torqevents.com';
  const m = await buildMessage(env, { to: email, subject: `${code} is your TorqEvents ticket code`, logoUrl: `${o}/email/logo.png`, data: {},
    body: `# Your code: ${code}\nEnter this code on **tickets.torqevents.com** to see your tickets. It works for 15 minutes.\n\nDidn't ask for this? You can ignore this email. Nobody can see your tickets without the code.` });
  const [r] = await sendBatch(env, [m]);
  await logResults(env, [{ sent_by: 'auto', to: email, subject: m.subject, template: 'tickets_code', category: 'Tickets', record_ref: 'code:' + email, status: r.ok ? 'sent' : 'failed', resend_id: r.id, error: r.error }]).catch(() => {});
}

export async function sendRefundEmail(env, orderId) {
  if (!env.RESEND_API_KEY) return { ok: false };
  const ord = await env.DB.prepare('SELECT * FROM tix_orders WHERE id = ?').bind(orderId).first();
  if (!ord || ord.status !== 'refunded' || ord.demo) return { ok: false };
  const c = await env.DB.prepare("INSERT OR IGNORE INTO tix_mail (ref, kind, sent_at) VALUES (?, 'refund', ?)").bind(orderId, now()).run();
  if (!c.meta.changes) return { ok: true, skipped: true };
  const e = await env.DB.prepare('SELECT * FROM tix_events WHERE id = ?').bind(ord.event_id).first();
  const items = JSON.parse(ord.items || '[]').map(i => `${i.qty} × ${i.name}`).join(', ');
  const paid = ord.total_cents > 0;
  return deliver(env, ord, {
    subject: paid ? `Your refund for ${e.name}` : `Your tickets for ${e.name} were canceled`,
    body: paid
      ? `# Your refund is on the way.\nHey ${firstName(ord.name)}, we've refunded **${$(ord.total_cents)}** for **${items}** to ${e.name}.\n\nIt goes back to the card or account you paid with. Banks usually take **5–10 business days** to show it.\n\nYour QR ticket${ord.qty === 1 ? ' no longer works' : 's no longer work'} at the gate.\n\n## Order ${ord.id.replace('ord_', '#')}\n- ${items}\n- **Refunded: ${$(ord.total_cents)}**\n\nQuestions? Just reply to this email.`
      : `# Your tickets were canceled.\nHey ${firstName(ord.name)}, your **${items}** for **${e.name}** ${ord.qty === 1 ? 'has' : 'have'} been canceled and the QR code${ord.qty === 1 ? '' : 's'} no longer work${ord.qty === 1 ? 's' : ''} at the gate.\n\nIf you think this is a mistake, just reply to this email.`,
  }, 'refund');
}

// Runs every minute from the Worker's cron. Cheap when nothing is due.
export async function runTicketJobs(env) {
  if (!env.DB || !env.RESEND_API_KEY) return;
  let budget = 25;
  const t = Date.now(), iso = x => new Date(x).toISOString();
  const events = (await env.DB.prepare("SELECT * FROM tix_events WHERE status != 'draft' AND starts_at > ? AND starts_at < ?").bind(iso(t - 4 * 864e5), iso(t + 8 * 864e5)).all()).results || [];
  for (const e of events) {
    const S = Date.parse(e.starts_at), E = Date.parse(e.ends_at || e.starts_at) ;
    const windows = [
      ['week', t >= S - 7 * 864e5 && t < S - 2 * 864e5, iso(t - 12 * H)],
      ['day', t >= S - 30 * H && t < S - 6 * H, iso(t - 6 * H)],
      ['dayof', t >= S - 4 * H && t < S, iso(t - 30 * 60e3)],
      ['thanks', t >= E + 16 * H && t < E + 72 * H, iso(E)],
    ];
    for (const [kind, open, paidBefore] of windows) {
      if (!open || budget <= 0) continue;
      const due = (await env.DB.prepare(`SELECT o.id FROM tix_orders o WHERE o.event_id = ? AND o.status = 'paid' AND o.demo = 0 AND o.paid_at < ?
        AND NOT EXISTS (SELECT 1 FROM tix_mail m WHERE m.ref = o.id AND m.kind = ?) LIMIT ?`).bind(e.id, paidBefore, kind, budget).all()).results || [];
      for (const o of due) { budget--; await sendOrderEmail(env, o.id, kind).catch(() => {}); }
    }
  }
  if (budget > 0) await abandoned(env, budget);
  await digest(env);
}

async function abandoned(env, budget) {
  const t = Date.now();
  const rows = (await env.DB.prepare(`SELECT o.* FROM tix_orders o JOIN tix_events e ON e.id = o.event_id WHERE o.status IN ('pending','expired') AND o.demo = 0 AND o.source = 'web'
    AND o.created_at < ? AND o.created_at > ? AND e.status = 'on_sale' AND e.starts_at > ?
    AND NOT EXISTS (SELECT 1 FROM tix_orders p WHERE p.email = o.email AND p.event_id = o.event_id AND p.status = 'paid')
    AND NOT EXISTS (SELECT 1 FROM tix_mail m WHERE m.ref = 'ab:' || o.email || ':' || o.event_id AND m.kind = 'abandoned') ORDER BY o.created_at DESC LIMIT ?`)
    .bind(new Date(t - 45 * 60e3).toISOString(), new Date(t - 24 * H).toISOString(), new Date(t).toISOString(), budget).all()).results || [];
  for (const ord of rows) {
    const c = await env.DB.prepare("INSERT OR IGNORE INTO tix_mail (ref, kind, sent_at) VALUES (?, 'abandoned', ?)").bind(`ab:${ord.email}:${ord.event_id}`, now()).run();
    if (!c.meta.changes) continue;
    const e = await env.DB.prepare('SELECT * FROM tix_events WHERE id = ?').bind(ord.event_id).first(), w = when(e);
    const items = JSON.parse(ord.items || '[]').map(i => `${i.qty} × ${i.name}`).join(', ');
    await deliver(env, ord, {
      subject: `Still coming to ${e.name}?`,
      body: `# Your tickets are still waiting.\nHey ${firstName(ord.name)}, looks like checkout didn't finish for **${items}**. Nothing was charged.\n\n::event | ${e.name} | ${w.date} | ${w.time} | ${[e.venue, e.city].filter(Boolean).join(', ')}\n\n[Finish getting tickets](${storeUrl(originOf(env, ord))})\n\nIf something went wrong at checkout, reply to this email and we'll help.`,
    }, 'abandoned', true).catch(() => {});
  }
}

// Monthly sales summary to the team: on the 1st at 9 AM Atlanta time, covering last month.
async function digest(env) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { ...ET, hour: 'numeric', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(p => [p.type, p.value]));
  if (parts.day !== '01' || Number(parts.hour) < 9) return;
  const y = Number(parts.year), m = Number(parts.month);
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const key = `${py}-${String(pm).padStart(2, '0')}`;
  const c = await env.DB.prepare("INSERT OR IGNORE INTO tix_mail (ref, kind, sent_at) VALUES (?, 'digest', ?)").bind(`digest:${key}`, now()).run();
  if (!c.meta.changes) return;
  // Last month in Atlanta time (paid_at is UTC, Atlanta is UTC-5/-4; -5h is close enough for a monthly total).
  const month = (await env.DB.prepare("SELECT e.name, COUNT(o.id) orders, COALESCE(SUM(o.qty),0) tickets, COALESCE(SUM(o.total_cents),0) gross FROM tix_orders o JOIN tix_events e ON e.id = o.event_id WHERE o.status = 'paid' AND o.demo = 0 AND substr(datetime(o.paid_at, '-5 hours'),1,7) = ? GROUP BY e.id ORDER BY gross DESC").bind(key).all()).results || [];
  const refunds = await env.DB.prepare("SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) amt FROM tix_orders WHERE status = 'refunded' AND demo = 0 AND substr(datetime(refunded_at, '-5 hours'),1,7) = ?").bind(key).first();
  const upcoming = (await env.DB.prepare("SELECT e.id, e.name, e.starts_at, (SELECT COALESCE(SUM(sold),0) FROM tix_types t WHERE t.event_id = e.id) sold, (SELECT SUM(capacity) FROM tix_types t WHERE t.event_id = e.id) cap FROM tix_events e WHERE COALESCE(e.archived,0) = 0 AND e.starts_at > ? ORDER BY e.starts_at").bind(now()).all()).results || [];
  if (!month.length && !upcoming.length) return;
  const tot = month.reduce((a, r) => ({ orders: a.orders + r.orders, tickets: a.tickets + r.tickets, gross: a.gross + r.gross }), { orders: 0, tickets: 0, gross: 0 });
  const label = new Date(Date.UTC(py, pm - 1, 15)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const portal = env.PORTAL_URL || 'https://portal.torqevents.com';
  const msg = {
    subject: `${label} ticket sales: ${tot.tickets} tickets · ${$(tot.gross)}`,
    body: `# ${label} ticket sales\n- **${tot.tickets}** tickets · **${tot.orders}** orders · **${$(tot.gross)}**${refunds.n ? `\n- ${refunds.n} refund${refunds.n === 1 ? '' : 's'} · −${$(refunds.amt)}` : ''}\n${month.length ? `\n## By show\n${month.map(r => `- ${r.name}: ${r.tickets} tickets · ${$(r.gross)}`).join('\n')}\n` : ''}${upcoming.length ? `\n## Coming up\n${upcoming.map(u => `- ${u.name} (${new Date(u.starts_at).toLocaleDateString('en-US', { ...ET, month: 'short', day: 'numeric' })}): ${u.sold}${u.cap ? ` of ${u.cap}` : ''} sold`).join('\n')}\n` : ''}\n[Open the sales dashboard](${portal}/tickets-admin)`,
  };
  await deliver(env, { email: String(env.TEAM_ALERT_TO || 'support@torqevents.com').toLowerCase(), id: 'digest', origin: portal }, msg, 'digest').catch(() => {});
}
