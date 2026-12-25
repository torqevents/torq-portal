// Sponsorship agreements for TORQ Business Manager.
//
// The team fills in the deal (package, shows, what's included, payment) and the agreement writes itself.
// TorqEvents signs by drawing a signature, then the sponsor gets a branded email with a private link.
// The sponsor confirms it's them with a 6-digit code sent to their email, reads the agreement, types their
// name, draws their signature and agrees to sign electronically.
//
// Proof it was signed, and when:
// - The agreement text is frozen when it's sent and fingerprinted with SHA-256. The signed copy shows the
//   fingerprint and checks it again every time it's opened, so any change would show.
// - An audit trail records every step (created, signed by TorqEvents, emailed, opened, code sent, code
//   confirmed, signed by the sponsor, completed) with the exact time, IP address, device and rough location.
//   Audit rows are only ever added, never edited.
// - Both signatures are stored as images with the time each was drawn. Both sides get the signed copy by email.
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';
import { bizUser } from './business.js';

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const ET = 'America/New_York';
const fmtET = (iso, o = { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) => iso ? new Date(iso).toLocaleString('en-US', { timeZone: ET, ...o }) + (o.hour ? ' ET' : '') : '';
const portal = env => env.PORTAL_URL || 'https://portal.torqevents.com';
const bizUrl = env => env.BUSINESS_URL || 'https://business.torqevents.com';

/* ---------------- what can go in an agreement ---------------- */
export const PKGS = {
  ignition: { name: 'Ignition', price: 635, shows: 1, items: ['booth', 'portal'] },
  turbo: { name: 'Turbo', price: 1200, shows: 2, items: ['booth', 'portal', 'offer', 'social', 'leads', 'placement'] },
  redline: { name: 'Redline', price: 5200, shows: 8, items: ['booth', 'portal', 'offer', 'social', 'premium_leads', 'placement'] },
  custom: { name: 'Custom', price: 0, shows: 1, items: ['booth', 'portal'] },
};
// [label, what the agreement says, add-on price when it isn't part of the package]
export const ITEMS = {
  booth: ['Vendor booth space', 'A vendor booth space at each show listed in this agreement.', 0],
  rental: ['Booth rental from TorqEvents', 'TorqEvents provides the booth setup for the Sponsor at each show.', 50],
  portal: ['TORQ Business Manager login', 'A login to TORQ Business Manager to track this sponsorship and its results.', 0],
  offer: ['Offer in every ticket', 'The Sponsor’s offer is shown to every ticket buyer after checkout, with views and codes used tracked in Business Manager.', 0],
  social: ['Website feature + Instagram collabs', 'A feature on the TorqEvents website and Instagram collaborations that fit TorqEvents’ content policy.', 0],
  leads: ['Customer leads', 'Customer leads in Business Manager from attendees who opted in to hear from sponsors that match their needs.', 0],
  premium_leads: ['Premium customer leads', 'Premium customer leads in Business Manager, matched to the Sponsor’s services.', 0],
  placement: ['Power + premium placement', 'Power at the booth and premium placement near the show entrance, where the TorqEvents booth is.', 120],
  car: ['Display vehicle space', 'Extra space next to the booth for one display vehicle.', 50],
};
const pkgOf = k => PKGS[k] || PKGS.custom;
const addonCost = (pkg, items) => items.filter(k => ITEMS[k] && !pkgOf(pkg).items.includes(k)).reduce((t, k) => t + ITEMS[k][2], 0);

function clean(p) {
  const pkg = PKGS[p.package] ? p.package : 'custom';
  const items = [...new Set((Array.isArray(p.items) ? p.items : pkgOf(pkg).items).filter(k => ITEMS[k]))];
  const shows = (Array.isArray(p.shows) ? p.shows : []).map(s => ({ name: str(s.name, 120), date: str(s.date, 60), venue: str(s.venue, 160) })).filter(s => s.name || s.date || s.venue).slice(0, 12);
  // Seasons, not dates: TorqEvents runs 4 seasons a year with 2 shows each, and agreements name the season (e.g. "Spring 2027").
  const seasons = {}; Object.entries(p.seasons && typeof p.seasons === 'object' ? p.seasons : {}).forEach(([k, v]) => { if (/^(spring|summer|fall|winter)-20\d\d$/.test(k) && (+v === 1 || +v === 2)) seasons[k] = +v; });
  const suggested = pkgOf(pkg).price + addonCost(pkg, items);
  const total = p.total === '' || p.total == null ? suggested : Math.max(0, Number(String(p.total).replace(/[$,]/g, '')) || 0);
  const mode = p.pay_mode === 'deposit' ? 'deposit' : p.pay_mode === 'due' ? 'due' : 'full';
  return {
    business: str(p.business, 120), signer_name: str(p.signer_name, 120), signer_title: str(p.signer_title, 80), signer_email: str(p.signer_email, 160).toLowerCase(),
    package: pkg, items, shows, seasons, total, suggested, pay_mode: mode, paid: Math.max(0, Number(String(p.paid || '').replace(/[$,]/g, '')) || 0), balance_due: str(p.balance_due, 80),
    term_end: str(p.term_end, 120), extra: str(p.extra, 4000),
  };
}

/* ---------------- the agreement document ---------------- */
// One self-contained page: white paper, black type and logo, red accents. Prints cleanly to PDF.
export function renderDoc(f, meta, origin) {
  const pk = pkgOf(f.package);
  const SN = { spring: 'Spring', summer: 'Summer', fall: 'Fall', winter: 'Winter' }, SO = { spring: 0, summer: 1, fall: 2, winter: 3 };
  const seas = Object.entries(f.seasons || {}).sort(([a], [b]) => (a.split('-')[1] - b.split('-')[1]) || (SO[a.split('-')[0]] - SO[b.split('-')[0]]));
  const nShows = seas.length ? seas.reduce((t, [, n]) => t + n, 0) : f.shows.length || 1;
  const shows = f.shows.length ? f.shows : [{ name: 'Show date to be announced', date: '', venue: '' }];
  const showRows = seas.length
    ? seas.map(([k, n]) => `<tr><td style="width:90px;color:#777">Season</td><td><b>${SN[k.split('-')[0]]} ${k.split('-')[1]}</b> · ${n === 2 ? 'both shows' : '1 show'}</td></tr>`).join('')
    : shows.map((s, i) => `<tr><td style="width:70px;color:#777">Show ${i + 1}</td><td><b>${esc(s.name || 'TorqEvents show')}</b>${s.date ? ' · ' + esc(s.date) : ''}${s.venue ? '<br><span style="color:#555">' + esc(s.venue) + '</span>' : ''}</td></tr>`).join('');
  const payLine = f.pay_mode === 'full' ? `Paid in full: <b>${money(f.total)}</b>.`
    : f.pay_mode === 'deposit' ? `<b>${money(f.paid)}</b> paid now. The remaining <b>${money(Math.max(0, f.total - f.paid))}</b> is due ${esc(f.balance_due || 'as agreed with TorqEvents')}.`
    : `<b>${money(f.total)}</b> due ${esc(f.balance_due || 'before the first show')}.`;
  const end = f.term_end || (seas.length ? `after the ${nShows === 1 ? 'show' : 'last show'} in the season${seas.length === 1 ? '' : 's'} listed above` : f.shows.length ? `after the ${f.shows.length === 1 ? 'show' : 'last show'} listed above` : 'after the show listed above');
  const extra = f.extra ? `<h2>7. Additional terms</h2><p style="white-space:pre-wrap">${esc(f.extra)}</p>` : '';
  return `<article class="tq-doc">
<style>
.tq-doc{font:15px/1.6 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:44px 48px}
.tq-doc .hd{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:3px solid #e2222c;padding-bottom:16px;margin-bottom:22px}
.tq-doc .hd img{height:30px}.tq-doc .no{text-align:right;font-size:12px;color:#555;line-height:1.5}.tq-doc .no b{color:#111}
.tq-doc h1{font-size:28px;line-height:1.15;margin:0 0 4px;letter-spacing:-.01em}.tq-doc .sub{color:#555;margin:0 0 22px}
.tq-doc h2{font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:26px 0 8px}
.tq-doc .box{border:1px solid #ddd;border-radius:10px;padding:14px 16px;display:grid;grid-template-columns:1fr 1fr;gap:10px 22px}
.tq-doc .box span{display:block;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#777}.tq-doc .box b{font-size:15px}
.tq-doc ul{margin:6px 0;padding-left:20px}.tq-doc li{margin:4px 0}.tq-doc table{width:100%;border-collapse:collapse}.tq-doc td{padding:8px 0;border-bottom:1px solid #eee;vertical-align:top}
.tq-doc .total{display:flex;justify-content:space-between;align-items:baseline;border-top:2px solid #111;margin-top:10px;padding-top:10px;font-size:17px}
.tq-doc .ft{margin-top:30px;padding-top:12px;border-top:1px solid #ddd;font-size:12px;color:#666;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
@media(max-width:600px){.tq-doc{padding:24px 18px}.tq-doc .box{grid-template-columns:1fr}.tq-doc h1{font-size:23px}}
</style>
<div class="hd"><img src="${origin}/brand/torq-logo-black.png" alt="TorqEvents"><div class="no">Agreement <b>${esc(meta.number || 'Draft')}</b><br>Issued ${esc(meta.issued || fmtET(now(), { month: 'long', day: 'numeric', year: 'numeric' }))}</div></div>
<h1>Sponsorship Agreement</h1><p class="sub">${esc(pk.name)} package · ${nShows} show${nShows === 1 ? '' : 's'}</p>
<div class="box"><div><span>TorqEvents</span><b>TORQ, LLC</b><br>doing business as TorqEvents</div><div><span>Sponsor</span><b>${esc(f.business || 'Sponsor business')}</b><br>${esc(f.signer_name || '')}${f.signer_title ? ', ' + esc(f.signer_title) : ''}</div></div>
<h2>1. Package</h2><p>The Sponsor is purchasing the <b>${esc(pk.name)}</b> sponsorship package from TorqEvents for ${seas.length ? `${nShows} show${nShows === 1 ? '' : 's'} in the season${seas.length === 1 ? '' : 's'} below. Each TorqEvents season has two shows; exact dates and venues are announced by TorqEvents` : `the show${nShows === 1 ? '' : 's'} below`}.</p>
<table>${showRows}</table>
<h2>2. What’s included</h2><ul>${f.items.map(k => `<li><b>${esc(ITEMS[k][0])}.</b> ${esc(ITEMS[k][1])}</li>`).join('')}</ul>
<h2>3. Payment</h2><div class="total"><span>Total</span><b>${money(f.total)}</b></div><p>${payLine}</p>
<h2>4. Term</h2><p>This agreement starts when both parties sign and ends ${esc(end)}.</p>
<h2>5. Show policies</h2><ul>
<li><b>No refunds.</b> All payments under this agreement are final, and TorqEvents does not give refunds. If something on TorqEvents’ end affects a show (for example, it’s delayed, rained out, moved or cancelled), the Sponsor’s package is moved to the next TorqEvents show. Moving the package to the next show is the only remedy TorqEvents offers.</li>
<li><b>Disputes and chargebacks.</b> The Sponsor agrees to contact TorqEvents at support@torqevents.com first about any payment concern. If the Sponsor files a dispute or chargeback with their bank or card company for any payment under this agreement, TorqEvents may end this agreement immediately, and the Sponsor and their business will be <b>permanently banned</b> from TorqEvents. This means no sponsoring, vendor space, TORQ Business Manager access or attending TorqEvents shows. The disputed amount remains owed, and TorqEvents may share this signed agreement and its signing record with the bank or card company.</li>
<li><b>No category exclusivity.</b> TorqEvents limits the number of businesses in each category and places competing businesses apart.</li>
<li><b>Show day.</b> The Sponsor follows TorqEvents’ setup times and show-day rules and is responsible for their own booth materials unless renting from TorqEvents.</li>
<li><b>Name and logo.</b> The Sponsor allows TorqEvents to use their business name and logo to promote the shows in this agreement.</li></ul>
<h2>6. Signing electronically</h2><p>Both parties agree to sign this agreement electronically. An electronic signature has the same effect as a handwritten one. Each signature is recorded with the time it was made and a record of how it was confirmed.</p>
${extra}
<div class="ft"><span>TORQ, LLC · doing business as TorqEvents</span><span>support@torqevents.com · +1 470-935-1840</span></div>
</article>`;
}
// Signature blocks + certificate, shown under the frozen agreement (not part of the fingerprint).
function sigBlock(a) {
  const cell = (who, name, title, sig, at, typed) => `<div style="flex:1;min-width:240px"><div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#777">${who}</div>
    <div style="height:84px;border-bottom:1.5px solid #111;display:flex;align-items:flex-end">${sig ? `<img src="${sig}" alt="Signature of ${esc(name)}" style="max-height:80px;max-width:100%">` : '<span style="color:#aaa;font-size:13px;padding-bottom:6px">Not signed yet</span>'}</div>
    <div style="margin-top:6px"><b>${esc(name || '')}</b>${title ? ', ' + esc(title) : ''}</div><div style="font-size:12px;color:#555">${at ? (typed ? 'Typed signature, adopted by the signer · signed ' : 'Signed ') + esc(fmtET(at)) : ''}</div></div>`;
  return `<section style="font:15px/1.6 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:0 48px 36px">
    <h2 style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:0 0 14px">Signatures</h2>
    <div style="display:flex;gap:28px;flex-wrap:wrap">${cell('For TorqEvents', a.torq_name, a.torq_title, a.torq_sig, a.torq_signed_at, a.torq_sig_method === 'typed')}${cell('For the Sponsor', a.signer_name, a.signer_title, a.sponsor_sig, a.sponsor_signed_at)}</div></section>`;
}
async function certBlock(env, a) {
  const ev = await all(env, 'SELECT * FROM biz_agreement_events WHERE agreement_id = ? ORDER BY id', a.id);
  const okHash = a.doc_html ? (await sha(a.doc_html)) === a.doc_hash : false;
  const NAMES = { logo: 'Logo uploaded', created: 'Agreement created', torq_signed: 'Signed by TorqEvents', sent: 'Emailed to the Sponsor', viewed: 'Opened by the Sponsor', code_sent: 'Signing code emailed', code_ok: 'Email code confirmed', sponsor_signed: 'Signed by the Sponsor', completed: 'Completed, copies emailed', reminded: 'Reminder emailed', voided: 'Cancelled', portal_link: 'Opened from Business Manager' };
  return `<section style="font:13px/1.55 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:22px 48px 40px;border-top:1px dashed #ccc">
    <h2 style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:0 0 8px">Certificate of completion</h2>${a.status === 'signed' ? `<p style="margin:0 0 10px"><b>Completed ${esc(fmtET(a.sponsor_signed_at))}.</b> Signed by both TorqEvents and the Sponsor. Each signature was confirmed as recorded below.</p>` : ''}
    <p style="margin:0 0 10px">Agreement <b>${esc(a.number)}</b> · Document fingerprint (SHA-256): <code style="font-size:11px;word-break:break-all">${esc(a.doc_hash || '')}</code><br>
    ${okHash ? '<span style="color:#16794b;font-weight:700">✓ Unchanged since it was sent for signing.</span>' : '<span style="color:#b42318;font-weight:700">The document doesn’t match its fingerprint.</span>'}</p>
    <table style="width:100%;border-collapse:collapse">${ev.map(e => `<tr><td style="padding:6px 8px 6px 0;border-bottom:1px solid #eee;white-space:nowrap;vertical-align:top">${esc(fmtET(e.at))}</td><td style="padding:6px 0;border-bottom:1px solid #eee"><b>${esc(NAMES[e.event] || e.event)}</b>${e.actor ? ' · ' + esc(e.actor) : ''}${e.detail ? ' · ' + esc(e.detail) : ''}<br><span style="color:#666">${[e.ip ? 'IP ' + e.ip : '', e.geo, e.ua ? e.ua.slice(0, 140) : ''].filter(Boolean).map(esc).join(' · ')}</span></td></tr>`).join('')}</table></section>`;
}

/* ---------------- helpers ---------------- */
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const first = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
function who(request) {
  const cf = request.cf || {};
  return { ip: request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '', ua: (request.headers.get('user-agent') || '').slice(0, 300), geo: [cf.city, cf.region, cf.country].filter(Boolean).join(', ') };
}
async function log(env, id, event, request, actor, detail) {
  const w = request ? who(request) : { ip: '', ua: '', geo: '' };
  await run(env, 'INSERT INTO biz_agreement_events (agreement_id, at, event, actor, ip, ua, geo, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, now(), event, actor || null, w.ip || null, w.ua || null, w.geo || null, detail || null);
}
// Email never blocks a signature: if sending fails, the step still completes and the failure is logged.
async function mail(env, to, name, subject, body, ref, by) {
  try {
    const m = await buildMessage(env, { to, subject, body, data: { name }, logoUrl: `${portal(env)}/email/logo.png` });
    const res = await sendBatch(env, [m]);
    await logResults(env, res.map(x => ({ sent_by: by ? by.id : null, sent_by_email: by ? by.email : 'system', to: x.to, subject: m.subject, template: 'agreement', category: 'Business Manager', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error }))).catch(() => {});
    return res[0] || {};
  } catch (e) { return { ok: false, error: e.message }; }
}
async function newToken(env, id, days, source) {
  const t = rand(24);
  await run(env, 'INSERT INTO biz_agreement_tokens (token_hash, agreement_id, expires, source) VALUES (?, ?, ?, ?)', await sha(t), id, new Date(Date.now() + days * 864e5).toISOString(), source);
  return t;
}
async function byToken(env, t) {
  if (!t || t.length < 20) return null;
  const row = await first(env, 'SELECT * FROM biz_agreement_tokens WHERE token_hash = ?', await sha(t));
  if (!row || row.expires < now()) return null;
  return first(env, 'SELECT * FROM biz_agreements WHERE id = ?', row.agreement_id);
}
const signLink = (env, t) => `${portal(env)}/agreement#t=${t}`;
const sigOk = s => typeof s === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s) && s.length > 1500 && s.length < 300000;
const listOut = a => ({ id: a.id, number: a.number, status: a.status, title: a.title, note: a.note, created_at: a.created_at, sent_at: a.sent_at, torq_signed_at: a.torq_signed_at, sponsor_signed_at: a.sponsor_signed_at, signer_name: a.signer_name, signer_email: a.signer_email, voided_at: a.voided_at, fields: J(a.fields, null) });

/* ---------------- team routes: /api/agree/... ---------------- */
export async function route(ctx, path) {
  const { request, env } = ctx;
  const url = new URL(request.url), origin = url.origin, method = request.method;
  // Public signing page routes use a private token, not a login.
  if (path.startsWith('public/')) return publicRoute(ctx, path.slice(7));
  if (path.startsWith('mine')) return mine(ctx, path);
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    if (path === 'options') {
      const shows = await all(env, "SELECT id, name, starts_at, venue, city FROM tix_events WHERE COALESCE(archived,0) = 0 ORDER BY starts_at");
      return json({ packages: PKGS, items: ITEMS, shows: shows.map(s => ({ name: s.name, date: s.starts_at ? fmtET(s.starts_at, { month: 'long', day: 'numeric', year: 'numeric' }) : '', venue: [s.venue, s.city].filter(Boolean).join(', ') })) });
    }
    if (path === 'list') {
      const rows = await all(env, 'SELECT * FROM biz_agreements WHERE account_id = ? ORDER BY created_at DESC', url.searchParams.get('account') || '');
      return json({ agreements: rows.map(listOut) });
    }
    if (path === 'preview' && method === 'POST') {
      const f = clean(body.fields || {});
      return json({ html: renderDoc(f, { number: 'Draft' }, origin), suggested: f.suggested });
    }
    // Save a draft (anything can change until it's sent).
    if (path === 'save' && method === 'POST') {
      const acct = await first(env, 'SELECT id, name FROM biz_accounts WHERE id = ?', str(body.account_id, 40));
      if (!acct) return json({ error: 'Business not found.' }, 404);
      const f = clean(body.fields || {});
      if (body.id) {
        const a = await first(env, "SELECT * FROM biz_agreements WHERE id = ? AND status = 'draft'", str(body.id, 60));
        if (!a) return json({ error: 'Only drafts can be changed. Cancel it and make a new one.' }, 400);
        await run(env, 'UPDATE biz_agreements SET fields = ?, title = ?, signer_name = ?, signer_title = ?, signer_email = ?, updated_at = ? WHERE id = ?', JSON.stringify(f), `${pkgOf(f.package).name} sponsorship`, f.signer_name, f.signer_title, f.signer_email, now(), a.id);
        return json({ id: a.id });
      }
      const id = uid();
      await run(env, "INSERT INTO biz_agreements (id, account_id, status, title, fields, signer_name, signer_title, signer_email, created_by, created_by_name, created_at, updated_at) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, acct.id, `${pkgOf(f.package).name} sponsorship`, JSON.stringify(f), f.signer_name, f.signer_title, f.signer_email, me.id, me.name, now(), now());
      await log(env, id, 'created', request, me.name);
      return json({ id });
    }
    // Sign as TorqEvents and email it: the text is frozen and fingerprinted from here on.
    if (path === 'send' && method === 'POST') {
      const a = await first(env, "SELECT * FROM biz_agreements WHERE id = ? AND status = 'draft'", str(body.id, 60));
      if (!a) return json({ error: 'This agreement was already sent.' }, 400);
      const f = J(a.fields, {});
      if (!f.business || !f.signer_name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.signer_email || '')) return json({ error: 'Add the business name, the signer’s name and their email first.' }, 400);
      if (!sigOk(body.signature)) return json({ error: 'Draw your signature first.' }, 400);
      if (!str(body.torq_name)) return json({ error: 'Type your full name.' }, 400);
      const year = new Date().getFullYear();
      const n = await first(env, "SELECT COUNT(*) AS n FROM biz_agreements WHERE number LIKE ?", `TQ-${year}-%`);
      const number = `TQ-${year}-${String((n ? n.n : 0) + 1).padStart(4, '0')}`;
      const issued = fmtET(now(), { month: 'long', day: 'numeric', year: 'numeric' });
      const html = renderDoc(f, { number, issued }, origin);
      const hash = await sha(html), w = who(request), T = now();
      await run(env, "UPDATE biz_agreements SET status = 'sent', number = ?, doc_html = ?, doc_hash = ?, sent_at = ?, torq_name = ?, torq_title = ?, torq_email = ?, torq_sig = ?, torq_signed_at = ?, torq_ip = ?, torq_ua = ?, torq_geo = ?, torq_sig_method = ? WHERE id = ?",
        number, html, hash, T, str(body.torq_name, 120), str(body.torq_title, 80), me.email, body.signature, T, w.ip, w.ua, w.geo, body.torq_sig_method === 'typed' ? 'typed' : 'drawn', a.id);
      await log(env, a.id, 'torq_signed', request, `${str(body.torq_name, 120)} (${me.email})`, body.torq_sig_method === 'typed' ? 'Typed and adopted a signature' : 'Drew signature');
      const t = await newToken(env, a.id, 30, 'email');
      const r = await mail(env, f.signer_email, f.signer_name, `TorqEvents sent you your sponsorship agreement to sign`,
        `Hi {{first_name}},\n\nThanks for sponsoring TorqEvents. Your **${pkgOf(f.package).name}** sponsorship agreement for **${f.business}** is ready for your signature.\n\nIt takes about two minutes: confirm it’s you with a code we email you, read the agreement, then sign with your finger or mouse. Right after signing, you can attach your logo (transparent background, plus a white version if you have one).\n\n[Review and sign](${signLink(env, t)})\n\nYou’ll also find it in TORQ Business Manager under Agreements.\n\nQuestions? Reply to this email or call +1 470-935-1840.\n\nBest regards,\nThe TorqEvents Team`,
        'agreement:' + a.id, me);
      await log(env, a.id, 'sent', null, f.signer_email, r.ok === false ? 'Email failed: ' + (r.error || '') : 'Agreement ' + number);
      return json({ ok: true, number, emailed: r.ok !== false });
    }
    if (path === 'remind' && method === 'POST') {
      const a = await first(env, "SELECT * FROM biz_agreements WHERE id = ? AND status = 'sent'", str(body.id, 60));
      if (!a) return json({ error: 'Only agreements waiting for a signature can be resent.' }, 400);
      const t = await newToken(env, a.id, 30, 'email');
      await mail(env, a.signer_email, a.signer_name, `Reminder: your TorqEvents sponsorship agreement`, `Hi {{first_name}},\n\nJust a reminder that your sponsorship agreement **${a.number}** is waiting for your signature.\n\n[Review and sign](${signLink(env, t)})\n\nBest regards,\nThe TorqEvents Team`, 'agreement:' + a.id, me);
      await log(env, a.id, 'reminded', null, a.signer_email);
      return json({ ok: true });
    }
    if (path === 'void' && method === 'POST') {
      const a = await first(env, 'SELECT * FROM biz_agreements WHERE id = ?', str(body.id, 60));
      if (!a || a.status === 'void') return json({ error: 'Agreement not found.' }, 404);
      if (a.status === 'draft') { await run(env, 'DELETE FROM biz_agreements WHERE id = ?', a.id); await run(env, 'DELETE FROM biz_agreement_events WHERE agreement_id = ?', a.id); return json({ ok: true, deleted: true }); }
      await run(env, "UPDATE biz_agreements SET status = 'void', voided_at = ?, void_reason = ? WHERE id = ?", now(), str(body.reason, 300), a.id);
      await run(env, 'DELETE FROM biz_agreement_tokens WHERE agreement_id = ?', a.id);
      await log(env, a.id, 'voided', request, me.name, str(body.reason, 300));
      return json({ ok: true });
    }
    // Already signed somewhere else for this term: the sponsor just sees "signed", with no document listed.
    if (path === 'external' && method === 'POST') {
      const acct = await first(env, 'SELECT id FROM biz_accounts WHERE id = ?', str(body.account_id, 40));
      if (!acct) return json({ error: 'Business not found.' }, 404);
      const id = uid();
      await run(env, "INSERT INTO biz_agreements (id, account_id, status, title, note, created_by, created_by_name, created_at, updated_at, sponsor_signed_at) VALUES (?, ?, 'signed_external', ?, ?, ?, ?, ?, ?, ?)",
        id, acct.id, str(body.title, 120) || 'Sponsorship agreement for this term', str(body.note, 300), me.id, me.name, now(), now(), now());
      await log(env, id, 'created', request, me.name, 'Marked as already signed for this term');
      return json({ id });
    }
    // Logos: ask the sponsor for theirs, see what's in, download it.
    if (path === 'logos') {
      const acc = url.searchParams.get('account') || '';
      const rows = await all(env, 'SELECT kind, name, type, size, uploaded_by, uploaded_at FROM biz_logos WHERE account_id = ?', acc);
      const req = await first(env, 'SELECT * FROM biz_logo_requests WHERE account_id = ?', acc);
      return json({ logos: rows, requested: req });
    }
    if (path === 'logo') {
      const row = await first(env, 'SELECT * FROM biz_logos WHERE account_id = ? AND kind = ?', url.searchParams.get('account') || '', url.searchParams.get('kind') || 'main');
      if (!row) return json({ error: 'No logo uploaded yet.' }, 404);
      return json({ name: row.name, type: row.type, data: row.data });
    }
    if (path === 'logo-request' && method === 'POST') {
      const acct = await first(env, 'SELECT id, name FROM biz_accounts WHERE id = ?', str(body.account_id, 40));
      if (!acct) return json({ error: 'Business not found.' }, 404);
      const users = await all(env, 'SELECT email, name FROM biz_users WHERE account_id = ? AND COALESCE(disabled,0) = 0', acct.id);
      const extra = str(body.email, 160).toLowerCase();
      const to = [...new Map([...users.map(u => [u.email.toLowerCase(), u.name || '']), ...(extra ? [[extra, '']] : [])]).entries()];
      if (!to.length) return json({ error: 'Add a login for them first, or type an email to send it to.' }, 400);
      for (const [em, nm] of to) await mail(env, em, nm, `Send us your logo for the TorqEvents website and flyers`,
        `Hi {{first_name}},

We’re adding **${acct.name}** to the TorqEvents website and our event flyers, and we need your logo.

Please send:
- **Your logo on a transparent background** (PNG or SVG works best)
- **A white version** of your logo, if you have one, for dark backgrounds

The easiest way is to upload it in TORQ Business Manager under Documents. It takes a minute.

[Upload your logo](${bizUrl(env)}/#documents)

Or just reply to this email with the files attached.

Thank you,
The TorqEvents Team`, 'logo-request:' + acct.id, me);
      await run(env, 'INSERT INTO biz_logo_requests (account_id, requested_at, requested_by, sent_to) VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET requested_at = excluded.requested_at, requested_by = excluded.requested_by, sent_to = excluded.sent_to', acct.id, now(), me.name, to.map(x => x[0]).join(', '));
      return json({ ok: true, sent_to: to.map(x => x[0]) });
    }
    if (path === 'view') {
      const a = await first(env, 'SELECT * FROM biz_agreements WHERE id = ?', url.searchParams.get('id') || '');
      if (!a) return json({ error: 'Agreement not found.' }, 404);
      const f = J(a.fields, {});
      const html = a.doc_html ? a.doc_html + sigBlock(a) + await certBlock(env, a) : a.status === 'draft' ? renderDoc(f, { number: 'Draft' }, origin) : '';
      return json({ agreement: listOut(a), html });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: e.message || 'Something went wrong.' }, 500); }
}

/* ---------------- sponsor side, signed into Business Manager: /api/agree/mine ---------------- */
async function mine(ctx, path) {
  try { return await mineInner(ctx, path); } catch (e) { return json({ error: 'Something went wrong. Try again in a moment.' }, 500); }
}
async function mineInner(ctx, path) {
  const { request, env } = ctx;
  const s = await bizUser(request, env);
  if (!s) return json({ error: 'Please sign in again.' }, 401);
  if (path === 'mine') {
    const rows = await all(env, "SELECT * FROM biz_agreements WHERE account_id = ? AND status IN ('sent','signed','signed_external') ORDER BY created_at DESC", s.acct.id);
    return json({ agreements: rows.map(a => ({ id: a.id, number: a.number, status: a.status, title: a.title, sent_at: a.sent_at, signed_at: a.sponsor_signed_at, external: a.status === 'signed_external' })) });
  }
  // Open one from the portal: a fresh private link just for this visit.
  if (path === 'mine/open' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const a = await first(env, "SELECT * FROM biz_agreements WHERE id = ? AND account_id = ? AND status IN ('sent','signed')", str(b.id, 60), s.acct.id);
    if (!a) return json({ error: 'Agreement not found.' }, 404);
    const t = await newToken(env, a.id, 1, 'portal');
    await log(env, a.id, 'portal_link', request, s.user.email);
    return json({ url: signLink(env, t) });
  }
  if (path === 'mine/logos') {
    const rows = await all(env, 'SELECT kind, name, type, size, uploaded_at FROM biz_logos WHERE account_id = ?', s.acct.id);
    const req = await first(env, 'SELECT requested_at FROM biz_logo_requests WHERE account_id = ?', s.acct.id);
    return json({ logos: rows, requested_at: req && req.requested_at });
  }
  if (path === 'mine/logo' && request.method === 'POST') {
    const r = await saveLogo(env, s.acct.id, s.acct.name, await request.json().catch(() => ({})), s.user.email, 'in Business Manager');
    return r.error ? json({ error: r.error }, 400) : json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}

/* ---------------- public signing page: /api/agree/public/... ---------------- */

// Saves a sponsor's logo (transparent or white version) to their account. Used by Business Manager and the agreement page.
async function saveLogo(env, accountId, accName, b, by, where) {
  const kind = b.kind === 'white' ? 'white' : 'main';
  const type = str(b.type, 60).toLowerCase(), data = String(b.data || '');
  if (!/^(image\/(png|svg\+xml|webp|jpeg)|application\/pdf)$/.test(type)) return { error: 'Upload a PNG, SVG, PDF, WEBP or JPG file.' };
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) return { error: 'That file couldn’t be read. Try again.' };
  const size = Math.floor(data.length * 3 / 4);
  if (size > 1200 * 1024) return { error: 'That file is over 1.2 MB. Email it to support@torqevents.com instead.' };
  await run(env, 'INSERT INTO biz_logos (account_id, kind, name, type, size, data, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, kind) DO UPDATE SET name = excluded.name, type = excluded.type, size = excluded.size, data = excluded.data, uploaded_by = excluded.uploaded_by, uploaded_at = excluded.uploaded_at',
    accountId, kind, str(b.name, 160), type, size, data, by, now());
  // No email for logo uploads: they show up in Business Manager, which keeps email use low.
  return { ok: true, kind };
}

async function publicRoute(ctx, path) {
  try { return await publicInner(ctx, path); } catch (e) { return json({ error: 'Something went wrong. Try again in a moment.' }, 500); }
}
async function publicInner(ctx, path) {
  const { request, env } = ctx;
  const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
  const t = request.method === 'GET' ? new URL(request.url).searchParams.get('t') : body.t;
  const a = await byToken(env, t);
  if (!a || a.status === 'void' || a.status === 'draft') return json({ error: a && a.status === 'void' ? 'This agreement was cancelled by TorqEvents.' : 'This link has expired or isn’t valid. Ask TorqEvents for a new one, or open it from TORQ Business Manager.' }, 404);
  const f = J(a.fields, {});
  const logoKinds = async () => (await all(env, 'SELECT kind, name FROM biz_logos WHERE account_id = ?', a.account_id)).map(r => ({ kind: r.kind, name: r.name }));
  const out = async () => ({ logos: await logoKinds(), number: a.number, status: a.status, business: f.business, signer_name: a.signer_name, signer_title: a.signer_title, email_hint: (a.signer_email || '').replace(/^(.).*?(@.*)$/, '$1•••$2'), html: a.doc_html + sigBlock(a) + (a.status === 'signed' ? await certBlock(env, a) : ''), verified: !!(a.code_verified_at && Date.now() - new Date(a.code_verified_at).getTime() < 30 * 60000) });
  if (path === 'view') {
    if (a.status === 'sent') await log(env, a.id, 'viewed', request, a.signer_email);
    return json(await out());
  }
  // Logos: the sponsor can attach them on the agreement page once they've confirmed it's them, or any time after signing.
  if (path === 'logo' && request.method === 'POST') {
    const okNow = a.status === 'signed' || (a.code_verified_at && Date.now() - new Date(a.code_verified_at).getTime() < 2 * 3600000);
    if (!okNow) return json({ error: 'Confirm the code from your email first.' }, 400);
    const r = await saveLogo(env, a.account_id, f.business || 'A sponsor', body, a.signer_email, `with their agreement ${a.number}`);
    if (r.error) return json({ error: r.error }, 400);
    await log(env, a.id, 'logo', request, a.signer_email, `Uploaded their ${r.kind === 'white' ? 'white logo' : 'logo'}`);
    return json({ ok: true, logos: await logoKinds() });
  }
  if (a.status !== 'sent') return json({ error: 'This agreement is already signed.' }, 400);
  if (path === 'code' && request.method === 'POST') {
    if ((a.codes_sent || 0) >= 8) return json({ error: 'Too many codes sent. Contact TorqEvents for help.' }, 429);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    await run(env, 'UPDATE biz_agreements SET code_hash = ?, code_expires = ?, code_tries = 0, codes_sent = COALESCE(codes_sent,0) + 1 WHERE id = ?', await sha(a.id + ':' + code), new Date(Date.now() + 10 * 60000).toISOString(), a.id);
    await mail(env, a.signer_email, a.signer_name, `${code} is your TorqEvents signing code`, `Hi {{first_name}},\n\nYour code to sign agreement **${a.number}** is:\n\n# ${code}\n\nIt works for 10 minutes. If you didn’t ask for this, you can ignore this email.\n\nBest regards,\nThe TorqEvents Team`, 'agreement:' + a.id, null);
    await log(env, a.id, 'code_sent', request, a.signer_email);
    return json({ ok: true });
  }
  if (path === 'verify' && request.method === 'POST') {
    if (!a.code_hash || a.code_expires < now()) return json({ error: 'That code expired. Send a new one.' }, 400);
    if ((a.code_tries || 0) >= 5) return json({ error: 'Too many tries. Send a new code.' }, 429);
    if (await sha(a.id + ':' + str(body.code, 6)) !== a.code_hash) { await run(env, 'UPDATE biz_agreements SET code_tries = COALESCE(code_tries,0) + 1 WHERE id = ?', a.id); return json({ error: 'That code isn’t right. Check your email and try again.' }, 400); }
    await run(env, 'UPDATE biz_agreements SET code_verified_at = ?, code_hash = NULL WHERE id = ?', now(), a.id);
    await log(env, a.id, 'code_ok', request, a.signer_email);
    return json({ ok: true });
  }
  if (path === 'sign' && request.method === 'POST') {
    if (!(a.code_verified_at && Date.now() - new Date(a.code_verified_at).getTime() < 30 * 60000)) return json({ error: 'Confirm the code from your email first.' }, 400);
    if (!body.consent) return json({ error: 'Tick the box to agree to sign electronically.' }, 400);
    if (!sigOk(body.signature)) return json({ error: 'Draw your signature first.' }, 400);
    const name = str(body.name, 120); if (name.length < 3) return json({ error: 'Type your full name.' }, 400);
    if ((await sha(a.doc_html)) !== a.doc_hash) return json({ error: 'This agreement can’t be signed right now. Contact TorqEvents.' }, 409);
    const w = who(request), T = now();
    await run(env, "UPDATE biz_agreements SET status = 'signed', signer_name = ?, signer_title = ?, sponsor_sig = ?, sponsor_signed_at = ?, sponsor_ip = ?, sponsor_ua = ?, sponsor_geo = ? WHERE id = ? AND status = 'sent'", name, str(body.title, 80) || a.signer_title, body.signature, T, w.ip, w.ua, w.geo, a.id);
    await log(env, a.id, 'sponsor_signed', request, `${name} (${a.signer_email})`, 'Typed name, drew signature, agreed to sign electronically');
    // Copies to both sides: the sponsor gets a long-lived link to the signed copy.
    const tv = await newToken(env, a.id, 365 * 3, 'copy');
    const link = signLink(env, tv), sent = [], failed = [];
    const r1 = await mail(env, a.signer_email, name, `Signed: your TorqEvents sponsorship agreement ${a.number}`, `Hi {{first_name}},\n\nThanks for signing. Your sponsorship agreement **${a.number}** is complete.\n\n[View your signed copy](${link})\n\nIt’s also saved in TORQ Business Manager under Agreements. You can print it or save it as a PDF from there.\n\nBest regards,\nThe TorqEvents Team`, 'agreement:' + a.id, null);
    (r1.ok === false ? failed : sent).push(a.signer_email);
    const teamTo = [a.torq_email || env.TEAM_ALERT_TO].filter(Boolean); // one notice, to whoever sent it
    for (const to of teamTo) { const r2 = await mail(env, to, '', `${f.business} signed agreement ${a.number}`, `Hi,\n\n**${f.business}** signed their **${pkgOf(f.package).name}** sponsorship agreement (${a.number}).\n\nSigned by ${name} on ${fmtET(T)}.\n\n[Open it in Business Manager](${portal(env)}/business-admin)\n\nThe TorqEvents Team`, 'agreement:' + a.id, null); (r2.ok === false ? failed : sent).push(to); }
    await log(env, a.id, 'completed', null, null, (sent.length ? 'Signed copy emailed to ' + sent.join(', ') : 'Signed') + (failed.length ? '. Email failed for ' + failed.join(', ') : ''));
    const fresh = await first(env, 'SELECT * FROM biz_agreements WHERE id = ?', a.id);
    return json({ ok: true, html: fresh.doc_html + sigBlock(fresh) + await certBlock(env, fresh) });
  }
  return json({ error: 'Not found' }, 404);
}
