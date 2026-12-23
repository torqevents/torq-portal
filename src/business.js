// TORQ Business Manager
// Sponsors sign in to see their package, their sponsorship status, the leads TORQ assigns them
// and how their ticket offer is doing. The TORQ team manages accounts, logins and leads from the
// portal (Business Manager tool).
//
// Sponsor sign-in is separate from team sign-in on purpose: sponsor logins live in D1, never in
// Supabase, so a sponsor account can never reach team data. Sessions are an HttpOnly cookie.

import { json, requireTeam, buildMessage, sendBatch, clean } from './lib/server.js';
import { qrPng } from './qr.js';

const now = () => new Date().toISOString();
const rid = (p, n = 12) => p + [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, n * 1.5);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const randToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const COOKIE = 'torq_biz';
const SESSION_DAYS = 30;

// Packages, as sold in the 2027 sponsorship deck. Features drive what each account sees.
export const PACKAGES = {
  ignition: { name: 'Ignition', price_cents: 63500, shows: 1, features: ['booth'] },
  turbo: { name: 'Turbo', price_cents: 120000, shows: 2, features: ['booth', 'offer', 'social', 'results'] },
  redline: { name: 'Redline', price_cents: 520000, shows: 8, features: ['booth', 'offer', 'social', 'results', 'leads'] },
  custom: { name: 'Custom', price_cents: null, shows: null, features: ['booth'] },
  house: { name: 'TorqEvents owner account', price_cents: null, shows: null, features: ['booth', 'offer', 'social', 'results', 'leads'] },
};
const FEATURES = ['booth', 'offer', 'social', 'results', 'leads'];
const STAGES = ['new', 'contacted', 'booked', 'not_interested'];

/* ---------------- passwords ---------------- */
async function hashPass(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return { hash: hex(bits), salt: hex(salt) };
}
function sameHex(a, b) { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const passOk = p => typeof p === 'string' && p.length >= 10 && p.length <= 200;

/* ---------------- 2-step sign-in (authenticator app, TOTP) ----------------
   Required on every Business Manager login. After the password, the person either scans a QR code
   (first time) or types the 6-digit code from their authenticator app. No code, no session. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(bytes) { let bits = 0, v = 0, out = ''; for (const b of bytes) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; }
function b32dec(s) { let bits = 0, v = 0; const out = []; for (const c of String(s).replace(/[\s=]/g, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); }
async function totpAt(secret, step) {
  const key = await crypto.subtle.importKey('raw', b32dec(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new ArrayBuffer(8), dv = new DataView(msg); dv.setUint32(0, Math.floor(step / 2 ** 32)); dv.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg)), o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
// Returns the matching 30-second step (one step of clock drift either way), or 0.
async function totpStep(secret, code) {
  code = String(code || '').replace(/\D/g, ''); if (code.length !== 6) return 0;
  const c = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) if (sameHex(await totpAt(secret, c + d), code)) return c + d;
  return 0;
}
const MFA_MIN = 10, MFA_TRIES = 5;
// Called once the password checks out. Hands back a short-lived ticket for the code step.
async function mfaChallenge(env, u) {
  const t = randToken(), exp = new Date(Date.now() + MFA_MIN * 60e3).toISOString();
  await env.DB.prepare('DELETE FROM biz_mfa WHERE user_id = ? OR expires < ?').bind(u.id, now()).run();
  if (u.totp_secret) {
    await env.DB.prepare('INSERT INTO biz_mfa (token_hash, user_id, secret, expires) VALUES (?,?,?,?)').bind(await sha(t), u.id, null, exp).run();
    return { mfa: 'verify', ticket: t };
  }
  const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));
  await env.DB.prepare('INSERT INTO biz_mfa (token_hash, user_id, secret, expires) VALUES (?,?,?,?)').bind(await sha(t), u.id, secret, exp).run();
  const uri = `otpauth://totp/${encodeURIComponent('TORQ Business:' + u.email)}?secret=${secret}&issuer=${encodeURIComponent('TORQ Business')}&algorithm=SHA1&digits=6&period=30`;
  const png = await qrPng(uri, 6, 2);
  let bin = ''; for (let i = 0; i < png.length; i += 0x8000) bin += String.fromCharCode(...png.subarray(i, i + 0x8000));
  return { mfa: 'setup', ticket: t, secret, qr: 'data:image/png;base64,' + btoa(bin) };
}
async function mfaVerify({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const t = String(p.ticket || '');
  if (!/^[a-f0-9]{64}$/.test(t)) return json({ error: 'Your sign-in timed out. Sign in again.', restart: true }, 410);
  const th = await sha(t);
  const row = await env.DB.prepare('SELECT * FROM biz_mfa WHERE token_hash = ?').bind(th).first();
  if (!row || row.expires < now()) return json({ error: 'Your sign-in timed out. Sign in again.', restart: true }, 410);
  if (row.tries >= MFA_TRIES) { await env.DB.prepare('DELETE FROM biz_mfa WHERE token_hash = ?').bind(th).run(); return json({ error: 'Too many wrong codes. Sign in again.', restart: true }, 429); }
  const u = await env.DB.prepare('SELECT * FROM biz_users WHERE id = ?').bind(row.user_id).first();
  if (!u || u.disabled) return json({ error: 'This login has been turned off. Contact the TORQ team at support@torqevents.com.', restart: true }, 403);
  const secret = row.secret || u.totp_secret;
  const step = secret ? await totpStep(secret, p.code) : 0;
  if (!step || (u.mfa_step && step <= u.mfa_step)) {
    await env.DB.prepare('UPDATE biz_mfa SET tries = tries + 1 WHERE token_hash = ?').bind(th).run();
    return json({ error: 'That code isn’t right. Enter the newest 6-digit code from your authenticator app.' }, 401);
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM biz_mfa WHERE token_hash = ?').bind(th),
    row.secret
      ? env.DB.prepare('UPDATE biz_users SET totp_secret = ?, mfa_on = ?, mfa_step = ? WHERE id = ?').bind(row.secret, now(), step, u.id)
      : env.DB.prepare('UPDATE biz_users SET mfa_step = ? WHERE id = ?').bind(step, u.id),
  ]);
  if (row.secret) await audit(env, u.account_id, u.email, 'mfa_on', null);
  return withCookie(json({ ok: true }), await startSession(env, u.id));
}

/* ---------------- sessions ---------------- */
function readCookie(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([a-f0-9]{64})'));
  return m ? m[1] : null;
}
const setCookie = (t, maxAge) => `${COOKIE}=${t}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
function withCookie(res, cookie) { const r = new Response(res.body, res); r.headers.append('set-cookie', cookie); r.headers.set('cache-control', 'no-store'); return r; }

async function startSession(env, userId) {
  const t = randToken();
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare('INSERT INTO biz_sessions (token_hash, user_id, expires, created_at) VALUES (?,?,?,?)').bind(await sha(t), userId, exp, now()).run();
  await env.DB.prepare('UPDATE biz_users SET last_login = ? WHERE id = ?').bind(now(), userId).run();
  return setCookie(t, SESSION_DAYS * 86400);
}

// The signed-in sponsor user plus their account, or null.
export async function bizUser(request, env) {
  const t = readCookie(request); if (!t) return null;
  const row = await env.DB.prepare(`SELECT u.*, s.expires FROM biz_sessions s JOIN biz_users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(await sha(t)).first();
  if (!row || row.expires < now() || row.disabled || !row.totp_secret) return null; // no 2-step sign-in, no access
  const acct = await env.DB.prepare('SELECT * FROM biz_accounts WHERE id = ?').bind(row.account_id).first();
  if (!acct || effStatus(acct) === 'ended') return null;
  return { user: row, acct };
}
const features = a => { try { const f = JSON.parse(a.features || 'null'); if (Array.isArray(f)) return f.filter(x => FEATURES.includes(x)); } catch {} return (PACKAGES[a.package] || PACKAGES.custom).features; };
// Sponsorships end on their own: after the 'active until' date passes, the account counts as ended
// until the team renews it (moves the date forward).
const todayET = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const daysLeft = a => a.ends_on ? Math.round((Date.parse(a.ends_on + 'T00:00:00Z') - Date.parse(todayET() + 'T00:00:00Z')) / 864e5) : null;
export function effStatus(a) { if (a.status === 'ended') return 'ended'; if (a.ends_on && a.ends_on < todayET()) return 'ended'; return a.status; }
// Seasons a sponsor is booked for, e.g. { "spring-2027": 1, "fall-2027": 2 }. TorqEvents runs 2 shows a season.
const SEASON_KEY = /^(spring|summer|fall|winter)-20\d\d$/;
function seasonsIn(v) {
  let o = v; if (typeof o === 'string') { try { o = JSON.parse(o); } catch { o = null; } }
  const out = {}; if (!o || typeof o !== 'object') return out;
  for (const [k, n] of Object.entries(o)) { const c = parseInt(n, 10); if (SEASON_KEY.test(k) && c >= 1) out[k] = Math.min(2, c); }
  return out;
}
function acctOut(a) {
  const pk = PACKAGES[a.package] || PACKAGES.custom;
  return { id: a.id, name: a.name, package: a.package, package_name: pk.name, price_cents: a.price_cents ?? pk.price_cents, status: effStatus(a), set_status: a.status, days_left: daysLeft(a), expired: a.status !== 'ended' && effStatus(a) === 'ended',
    shows_included: a.shows_included ?? pk.shows, seasons: seasonsIn(a.seasons), features: features(a), starts_on: a.starts_on, ends_on: a.ends_on, website: a.website, logo_url: a.logo_url };
}

/* ---------------- emails ---------------- */
function bizBase(env, request) { return (env.BUSINESS_URL || (new URL(request.url).origin + '/business')).replace(/\/$/, '') + '/'; }
async function mailLink(env, request, user, acctName, kind) {
  const t = randToken();
  const days = kind === 'invite' ? 7 : 1;
  await env.DB.prepare('INSERT INTO biz_tokens (token_hash, user_id, kind, expires) VALUES (?,?,?,?)').bind(await sha(t), user.id, kind, new Date(Date.now() + days * 864e5).toISOString()).run();
  const link = `${bizBase(env, request)}#set=${t}`;
  const origin = new URL(request.url).origin;
  const invite = kind === 'invite';
  const subject = invite ? `Your TORQ Business Manager login for ${acctName}` : 'Reset your TORQ Business Manager password';
  const body = invite
    ? `Hi {{first_name}},\n\nYou've been added to **${acctName}**'s TORQ Business Manager. It's where you'll see your sponsorship, your leads and how your ticket offer is doing.\n\n[Set up your login](${link})\n\nThis link works for 7 days. After that, ask the TORQ team for a new one.\n\nWelcome to TORQ,\nThe TorqEvents team`
    : `Hi {{first_name}},\n\nSomeone asked to reset the password for your TORQ Business Manager login. If that was you, set a new one here:\n\n[Choose a new password](${link})\n\nThis link works for 24 hours. If you didn't ask for this, you can ignore this email.\n\nThe TorqEvents team`;
  const msg = await buildMessage(env, { to: user.email, subject, body, data: { name: user.name || '' }, logoUrl: `${origin}/email/logo.png` });
  const [r] = await sendBatch(env, [msg]);
  return r && r.ok;
}
async function audit(env, account_id, actor, action, detail) {
  await env.DB.prepare('INSERT INTO biz_audit (account_id, actor, action, detail, at) VALUES (?,?,?,?,?)').bind(account_id || null, actor || null, action, detail ? str(JSON.stringify(detail), 1000) : null, now()).run();
}

/* =================================================================
   Sponsor side  /api/biz/...
   ================================================================= */
async function login({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const email = clean(p.email);
  const u = EMAIL_RE.test(email) ? await env.DB.prepare('SELECT * FROM biz_users WHERE email = ?').bind(email).first() : null;
  const fail = () => json({ error: 'That email and password don’t match. Try again or reset your password.' }, 401);
  if (!u || !u.pass_hash) { await hashPass(String(p.password || 'x')); return fail(); }
  const h = await hashPass(String(p.password || ''), u.pass_salt);
  if (!sameHex(h.hash, u.pass_hash)) return fail();
  if (u.disabled) return json({ error: 'This login has been turned off. Contact the TORQ team at support@torqevents.com.' }, 403);
  const a = await env.DB.prepare('SELECT status, ends_on FROM biz_accounts WHERE id = ?').bind(u.account_id).first();
  if (!a || effStatus(a) === 'ended') return json({ error: a && a.ends_on && a.status !== 'ended' ? `This sponsorship ended on ${a.ends_on}, so the Business Manager is closed. Contact support@torqevents.com to renew.` : 'This sponsorship has ended, so the Business Manager is closed. Contact support@torqevents.com to renew.' }, 403);
  return json(await mfaChallenge(env, u));
}
async function logout({ request, env }) {
  const t = readCookie(request);
  if (t) await env.DB.prepare('DELETE FROM biz_sessions WHERE token_hash = ?').bind(await sha(t)).run();
  return withCookie(json({ ok: true }), setCookie('', 0));
}
async function me({ request, env }) {
  const s = await bizUser(request, env);
  if (!s) return json({ signedIn: false });
  const f = features(s.acct);
  const counts = await env.DB.prepare(`SELECT COUNT(*) n, SUM(stage='new') fresh FROM biz_leads WHERE account_id = ?`).bind(s.acct.id).first();
  return json({ signedIn: true, user: { name: s.user.name, email: s.user.email, onboarded: !!s.user.onboarded },
    account: acctOut(s.acct), leads: f.includes('leads') ? { total: counts.n || 0, fresh: counts.fresh || 0 } : null });
}
async function onboarded({ request, env }) {
  const s = await bizUser(request, env); if (!s) return json({ error: 'Please sign in.' }, 401);
  await env.DB.prepare('UPDATE biz_users SET onboarded = 1 WHERE id = ?').bind(s.user.id).run();
  return json({ ok: true });
}
async function activeOrStop(request, env, feature) {
  const s = await bizUser(request, env);
  if (!s) return { err: json({ error: 'Please sign in.' }, 401) };
  if (effStatus(s.acct) !== 'active') return { err: json({ error: 'Your sponsorship is paused, so this is locked for now. Contact support@torqevents.com.' }, 403) };
  if (feature && !features(s.acct).includes(feature)) return { err: json({ error: 'This isn’t part of your package.', locked: true }, 403) };
  return { s };
}
async function leads({ request, env }) {
  const { s, err } = await activeOrStop(request, env, 'leads'); if (err) return err;
  const rows = (await env.DB.prepare('SELECT id, snapshot, stage, biz_note, assigned_at FROM biz_leads WHERE account_id = ? ORDER BY assigned_at DESC LIMIT 500').bind(s.acct.id).all()).results || [];
  return json({ leads: rows.map(r => ({ id: r.id, stage: r.stage, note: r.biz_note || '', assigned_at: r.assigned_at, ...JSON.parse(r.snapshot || '{}') })) });
}
async function leadUpdate({ request, env }) {
  const { s, err } = await activeOrStop(request, env, 'leads'); if (err) return err;
  const p = await request.json().catch(() => ({}));
  const stage = STAGES.includes(p.stage) ? p.stage : null;
  const r = await env.DB.prepare(`UPDATE biz_leads SET stage = COALESCE(?, stage), biz_note = COALESCE(?, biz_note), updated_at = ? WHERE id = ? AND account_id = ?`)
    .bind(stage, p.note == null ? null : str(p.note, 1000), now(), str(p.id, 40), s.acct.id).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: 'Lead not found.' }, 404);
}
async function results({ request, env }) {
  const { s, err } = await activeOrStop(request, env, 'results'); if (err) return err;
  const rows = (await env.DB.prepare(`SELECT o.id, o.title, o.code, o.views, o.clicks, o.claims, o.active, e.name event_name, e.starts_at
    FROM biz_offer_links l JOIN tix_offers o ON o.id = l.offer_id LEFT JOIN tix_events e ON e.id = o.event_id WHERE l.account_id = ? ORDER BY e.starts_at DESC`).bind(s.acct.id).all()).results || [];
  return json({ offers: rows });
}
async function tokenInfo({ request, env }) {
  const t = new URL(request.url).searchParams.get('t') || '';
  if (!/^[a-f0-9]{64}$/.test(t)) return json({ error: 'This link is not valid.' }, 400);
  const row = await env.DB.prepare('SELECT k.*, u.email, u.name FROM biz_tokens k JOIN biz_users u ON u.id = k.user_id WHERE k.token_hash = ?').bind(await sha(t)).first();
  if (!row || row.used || row.expires < now()) return json({ error: 'This link has expired or was already used. Ask for a new one below.' }, 410);
  return json({ ok: true, email: row.email, name: row.name, kind: row.kind });
}
async function setPassword({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const t = String(p.token || '');
  if (!/^[a-f0-9]{64}$/.test(t)) return json({ error: 'This link is not valid.' }, 400);
  if (!passOk(p.password)) return json({ error: 'Use at least 10 characters for your password.' }, 400);
  const th = await sha(t);
  const row = await env.DB.prepare('SELECT * FROM biz_tokens WHERE token_hash = ?').bind(th).first();
  if (!row || row.used || row.expires < now()) return json({ error: 'This link has expired or was already used.' }, 410);
  const u = await env.DB.prepare('SELECT * FROM biz_users WHERE id = ?').bind(row.user_id).first();
  if (!u || u.disabled) return json({ error: 'This login has been turned off.' }, 403);
  const h = await hashPass(p.password);
  await env.DB.batch([
    env.DB.prepare('UPDATE biz_tokens SET used = 1 WHERE token_hash = ?').bind(th),
    env.DB.prepare('UPDATE biz_users SET pass_hash = ?, pass_salt = ?, activated_at = COALESCE(activated_at, ?), name = COALESCE(?, name) WHERE id = ?').bind(h.hash, h.salt, now(), p.name ? str(p.name, 80) : null, u.id),
    env.DB.prepare('DELETE FROM biz_sessions WHERE user_id = ?').bind(u.id),
  ]);
  return json(await mfaChallenge(env, u)); // a new password never skips the authenticator code
}
async function forgot({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const email = clean(p.email);
  // Same answer either way, so nobody can check who has an account.
  if (EMAIL_RE.test(email)) {
    const u = await env.DB.prepare('SELECT u.*, a.name acct_name, a.status, a.ends_on FROM biz_users u JOIN biz_accounts a ON a.id = u.account_id WHERE u.email = ?').bind(email).first();
    const recent = u && await env.DB.prepare("SELECT 1 FROM biz_tokens WHERE user_id = ? AND kind = 'reset' AND expires > ?").bind(u.id, new Date(Date.now() + 864e5 - 120e3).toISOString()).first();
    if (u && !u.disabled && effStatus({ status: u.status, ends_on: u.ends_on }) !== 'ended' && !recent) await mailLink(env, request, u, u.acct_name, u.pass_hash ? 'reset' : 'invite');
  }
  return json({ ok: true });
}
// The sponsor's own ticket offer: one per business. It shows to ticket buyers at every TORQ show
// while the sponsorship is active. Sponsors only ever see and change their own.
async function ownOffer(env, acctId) {
  return env.DB.prepare(`SELECT o.* FROM biz_offer_links l JOIN tix_offers o ON o.id = l.offer_id WHERE l.account_id = ? ORDER BY o.created_at DESC LIMIT 1`).bind(acctId).first();
}
const offerOut = o => o && { id: o.id, title: o.title, details: o.details || '', code: o.code || '', url: o.url || '', cta: o.cta || '', live: !!o.active, views: o.views || 0, clicks: o.clicks || 0, claims: o.claims || 0 };
async function offerGet({ request, env }) {
  const { s, err } = await activeOrStop(request, env, 'offer'); if (err) return err;
  return json({ offer: offerOut(await ownOffer(env, s.acct.id)), sponsor: s.acct.name });
}
async function offerSave({ request, env }) {
  const { s, err } = await activeOrStop(request, env, 'offer'); if (err) return err;
  const p = await request.json().catch(() => ({}));
  const title = str(p.title, 90), details = str(p.details, 280), cta = str(p.cta, 24);
  const code = str(p.code, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  let url = str(p.url, 300);
  if (!title) return json({ error: 'Add your offer, like “15% off your first detail”.' }, 400);
  if (url) { if (!/^https?:\/\//i.test(url)) url = 'https://' + url; try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw 0; url = u.href; } catch { return json({ error: 'That link doesn’t look right. Use your website or booking page.' }, 400); } }
  if (!code && !url) return json({ error: 'Add a code, a link, or both, so buyers can use your offer.' }, 400);
  const live = p.live === false ? 0 : 1;
  const cur = await ownOffer(env, s.acct.id);
  if (cur) {
    await env.DB.prepare('UPDATE tix_offers SET sponsor=?, title=?, details=?, code=?, url=?, cta=?, active=?, logo=COALESCE(logo, ?), sample=0 WHERE id = ?')
      .bind(s.acct.name, title, details || null, code || null, url || null, cta || null, live, s.acct.logo_url || null, cur.id).run();
  } else {
    const id = rid('of_');
    await env.DB.batch([
      env.DB.prepare('INSERT INTO tix_offers (id, event_id, sponsor, title, details, code, url, logo, cta, active, sample, sort, created_at) VALUES (?,NULL,?,?,?,?,?,?,?,?,0,50,?)')
        .bind(id, s.acct.name, title, details || null, code || null, url || null, s.acct.logo_url || null, cta || null, live, now()),
      env.DB.prepare('INSERT INTO biz_offer_links (offer_id, account_id) VALUES (?,?)').bind(id, s.acct.id),
    ]);
  }
  await audit(env, s.acct.id, s.user.email, cur ? 'offer_updated' : 'offer_created', { title, live });
  return json({ ok: true, offer: offerOut(await ownOffer(env, s.acct.id)) });
}

// Vehicle form: the car owner ticked "share my details with TORQ sponsors".
async function optin({ request, env }) {
  const p = await request.json().catch(() => ({}));
  const id = str(p.id, 64);
  if (!/^[0-9a-z-]{8,64}$/i.test(id)) return json({ ok: false }, 400);
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/submissions?id=eq.${id}&select=id,submitted_at`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } });
  const row = r.ok ? (await r.json())[0] : null;
  // Only a brand-new entry can be opted in this way (the form calls this right after it submits).
  if (!row || (row.submitted_at && Date.now() - Date.parse(row.submitted_at) > 3600e3)) return json({ ok: false }, 404);
  await env.DB.prepare('INSERT OR IGNORE INTO biz_optin (submission_id, created_at) VALUES (?,?)').bind(id, now()).run();
  return json({ ok: true });
}

/* =================================================================
   Team side  /api/biz/admin/...   (TORQ team, signed in to the portal)
   ================================================================= */
async function team(request, env) { const me = await requireTeam(request, env); return me; }

async function adminAccounts({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const accts = (await env.DB.prepare('SELECT * FROM biz_accounts ORDER BY (status = \'active\') DESC, name').all()).results || [];
  const users = (await env.DB.prepare('SELECT id, account_id, email, name, invited_at, activated_at, last_login, disabled, mfa_on FROM biz_users ORDER BY created_at').all()).results || [];
  const lc = (await env.DB.prepare('SELECT account_id, COUNT(*) n, SUM(stage=\'new\') fresh FROM biz_leads GROUP BY account_id').all()).results || [];
  const links = (await env.DB.prepare('SELECT l.offer_id, l.account_id, o.title, o.views, o.clicks, o.claims FROM biz_offer_links l JOIN tix_offers o ON o.id = l.offer_id').all()).results || [];
  return json({ packages: PACKAGES, features: FEATURES, accounts: accts.map(a => ({ ...acctOut(a), notes: a.notes,
    users: users.filter(u => u.account_id === a.id), leads: lc.find(x => x.account_id === a.id) || { n: 0, fresh: 0 }, offers: links.filter(l => l.account_id === a.id) })) });
}
async function adminSaveAccount({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const name = str(p.name, 120); if (!name) return json({ error: 'Add the business name.' }, 400);
  const pkg = PACKAGES[p.package] ? p.package : 'custom';
  const status = ['active', 'paused', 'ended'].includes(p.status) ? p.status : 'active';
  const feats = Array.isArray(p.features) ? p.features.filter(f => FEATURES.includes(f)) : PACKAGES[pkg].features;
  const price = p.price === '' || p.price == null ? null : Math.round(Number(String(p.price).replace(/[$,]/g, '')) * 100);
  const seasons = seasonsIn(p.seasons), booked = Object.values(seasons).reduce((t, n) => t + n, 0);
  // When seasons are picked, the show count is simply the total of the shows booked in them.
  const shows = booked ? booked : p.shows_included === '' || p.shows_included == null ? null : Math.max(0, Math.min(99, parseInt(p.shows_included, 10) || 0));
  const fields = [name, pkg, Number.isFinite(price) ? price : null, status, shows, booked ? JSON.stringify(seasons) : null, JSON.stringify(feats), str(p.starts_on, 10) || null, str(p.ends_on, 10) || null, str(p.website, 200) || null, str(p.notes, 2000) || null, now()];
  let id = str(p.id, 40);
  if (id) {
    const before = await env.DB.prepare('SELECT status FROM biz_accounts WHERE id = ?').bind(id).first();
    if (!before) return json({ error: 'Account not found.' }, 404);
    await env.DB.prepare('UPDATE biz_accounts SET name=?, package=?, price_cents=?, status=?, shows_included=?, seasons=?, features=?, starts_on=?, ends_on=?, website=?, notes=?, updated_at=? WHERE id = ?').bind(...fields, id).run();
    // Ending a sponsorship signs everyone on that account out straight away.
    if (status === 'ended') await env.DB.prepare('DELETE FROM biz_sessions WHERE user_id IN (SELECT id FROM biz_users WHERE account_id = ?)').bind(id).run();
    if (before.status !== status) await audit(env, id, me.email, 'status', { from: before.status, to: status });
  } else {
    id = rid('ba_');
    await env.DB.prepare('INSERT INTO biz_accounts (name, package, price_cents, status, shows_included, seasons, features, starts_on, ends_on, website, notes, updated_at, id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(...fields, id, me.email, now()).run();
    await audit(env, id, me.email, 'created', { name, pkg });
  }
  return json({ ok: true, id });
}
async function adminDeleteAccount({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (!me.admin) return json({ error: 'Only portal admins can delete a business account.' }, 403);
  const id = str((await request.json().catch(() => ({}))).id, 40);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM biz_sessions WHERE user_id IN (SELECT id FROM biz_users WHERE account_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM biz_tokens WHERE user_id IN (SELECT id FROM biz_users WHERE account_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM biz_mfa WHERE user_id IN (SELECT id FROM biz_users WHERE account_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM biz_users WHERE account_id = ?').bind(id),
    env.DB.prepare('DELETE FROM biz_leads WHERE account_id = ?').bind(id),
    env.DB.prepare('DELETE FROM biz_offer_links WHERE account_id = ?').bind(id),
    env.DB.prepare('DELETE FROM biz_accounts WHERE id = ?').bind(id),
  ]);
  await audit(env, id, me.email, 'deleted', null);
  return json({ ok: true });
}
async function adminUser({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const action = p.action;
  if (action === 'add') {
    const email = clean(p.email); if (!EMAIL_RE.test(email)) return json({ error: 'Enter a valid email.' }, 400);
    const a = await env.DB.prepare('SELECT * FROM biz_accounts WHERE id = ?').bind(str(p.account_id, 40)).first();
    if (!a) return json({ error: 'Account not found.' }, 404);
    const exists = await env.DB.prepare('SELECT account_id FROM biz_users WHERE email = ?').bind(email).first();
    if (exists) return json({ error: exists.account_id === a.id ? 'That person already has a login on this account.' : 'That email already has a login on another business account.' }, 409);
    const u = { id: rid('bu_'), account_id: a.id, email, name: str(p.name, 80) || null };
    await env.DB.prepare('INSERT INTO biz_users (id, account_id, email, name, invited_at, created_at) VALUES (?,?,?,?,?,?)').bind(u.id, a.id, email, u.name, now(), now()).run();
    const sent = await mailLink(env, request, u, a.name, 'invite');
    await audit(env, a.id, me.email, 'user_added', { email });
    return json({ ok: true, sent });
  }
  const u = await env.DB.prepare('SELECT u.*, a.name acct_name FROM biz_users u JOIN biz_accounts a ON a.id = u.account_id WHERE u.id = ?').bind(str(p.user_id, 40)).first();
  if (!u) return json({ error: 'Login not found.' }, 404);
  if (action === 'resend') { const sent = await mailLink(env, request, u, u.acct_name, u.pass_hash ? 'reset' : 'invite'); await env.DB.prepare('UPDATE biz_users SET invited_at = ? WHERE id = ?').bind(now(), u.id).run(); return json({ ok: true, sent }); }
  if (action === 'disable' || action === 'enable') {
    await env.DB.prepare('UPDATE biz_users SET disabled = ? WHERE id = ?').bind(action === 'disable' ? 1 : 0, u.id).run();
    if (action === 'disable') await env.DB.prepare('DELETE FROM biz_sessions WHERE user_id = ?').bind(u.id).run();
    await audit(env, u.account_id, me.email, 'user_' + action, { email: u.email });
    return json({ ok: true });
  }
  if (action === 'reset_mfa') {
    // Lost phone: clears the authenticator and signs them out. They scan a new QR code at next sign-in.
    await env.DB.batch([
      env.DB.prepare('UPDATE biz_users SET totp_secret = NULL, mfa_on = NULL, mfa_step = NULL WHERE id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM biz_sessions WHERE user_id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM biz_mfa WHERE user_id = ?').bind(u.id),
    ]);
    await audit(env, u.account_id, me.email, 'mfa_reset', { email: u.email });
    return json({ ok: true });
  }
  if (action === 'remove') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM biz_sessions WHERE user_id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM biz_mfa WHERE user_id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM biz_tokens WHERE user_id = ?').bind(u.id),
      env.DB.prepare('DELETE FROM biz_users WHERE id = ?').bind(u.id),
    ]);
    await audit(env, u.account_id, me.email, 'user_removed', { email: u.email });
    return json({ ok: true });
  }
  return json({ error: 'Unknown action.' }, 400);
}
// Vehicle submissions the team can hand out as leads.
async function adminSubs({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };
  const [sr, er] = await Promise.all([
    fetch(`${env.SUPABASE_URL}/rest/v1/submissions?select=id,full_name,email,phone,vehicle,social,status,event_id,submitted_at&order=submitted_at.desc&limit=500`, { headers: H }),
    fetch(`${env.SUPABASE_URL}/rest/v1/events?select=id,name`, { headers: H }),
  ]);
  const subs = sr.ok ? await sr.json() : [];
  const evs = er.ok ? await er.json() : [];
  const opt = new Set(((await env.DB.prepare('SELECT submission_id FROM biz_optin').all()).results || []).map(r => r.submission_id));
  const asg = (await env.DB.prepare('SELECT l.submission_id, l.account_id, a.name FROM biz_leads l JOIN biz_accounts a ON a.id = l.account_id').all()).results || [];
  return json({ subs: subs.map(s => ({ ...s, show: (evs.find(e => e.id === s.event_id) || {}).name || '', optin: opt.has(s.id),
    assigned: asg.filter(x => x.submission_id === s.id).map(x => ({ account_id: x.account_id, name: x.name })) })) });
}
async function adminAssign({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const p = await request.json().catch(() => ({}));
  const a = await env.DB.prepare('SELECT * FROM biz_accounts WHERE id = ?').bind(str(p.account_id, 40)).first();
  if (!a) return json({ error: 'Pick a business.' }, 400);
  const ids = (Array.isArray(p.submission_ids) ? p.submission_ids : []).map(x => str(x, 64)).filter(x => /^[0-9a-z-]{8,64}$/i.test(x)).slice(0, 200);
  if (p.remove) {
    if (ids.length) await env.DB.batch(ids.map(id => env.DB.prepare('DELETE FROM biz_leads WHERE account_id = ? AND submission_id = ?').bind(a.id, id)));
    await audit(env, a.id, me.email, 'leads_removed', { n: ids.length });
    return json({ ok: true, removed: ids.length });
  }
  if (!ids.length) return json({ error: 'Select at least one car.' }, 400);
  const opt = new Set(((await env.DB.prepare(`SELECT submission_id FROM biz_optin WHERE submission_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || []).map(r => r.submission_id));
  const ok = ids.filter(id => opt.has(id));
  if (!ok.length) return json({ error: 'None of these owners agreed to share their details with sponsors, so they can’t be sent as leads.' }, 400);
  const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` };
  const sr = await fetch(`${env.SUPABASE_URL}/rest/v1/submissions?id=in.(${ok.join(',')})&select=id,full_name,email,phone,vehicle,social,event_id,submitted_at`, { headers: H });
  const rows = sr.ok ? await sr.json() : [];
  const evIds = [...new Set(rows.map(r => r.event_id).filter(Boolean))];
  const evs = evIds.length ? await (await fetch(`${env.SUPABASE_URL}/rest/v1/events?id=in.(${evIds.join(',')})&select=id,name`, { headers: H })).json().catch(() => []) : [];
  const t = now();
  const stmts = rows.map(r => env.DB.prepare('INSERT OR IGNORE INTO biz_leads (id, account_id, submission_id, snapshot, stage, assigned_by, assigned_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(rid('bl_'), a.id, r.id, JSON.stringify({ name: r.full_name, email: r.email, phone: r.phone, vehicle: r.vehicle, social: r.social, show: (evs.find(e => e.id === r.event_id) || {}).name || '', submitted_at: r.submitted_at }), 'new', me.email, t, t));
  let added = 0;
  if (stmts.length) for (const res of await env.DB.batch(stmts)) added += res.meta.changes || 0;
  await audit(env, a.id, me.email, 'leads_assigned', { n: added });
  return json({ ok: true, added, skipped: ids.length - ok.length });
}
async function adminOffers({ request, env }) {
  const me = await team(request, env); if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  if (request.method === 'POST') {
    const p = await request.json().catch(() => ({}));
    const offer = str(p.offer_id, 40);
    if (p.account_id) {
      const has = await env.DB.prepare('SELECT offer_id FROM biz_offer_links WHERE account_id = ? AND offer_id != ?').bind(str(p.account_id, 40), offer).first();
      if (has) return json({ error: 'That business already has its offer. Each business gets one, so unlink the other first.' }, 409);
      await env.DB.prepare('INSERT OR REPLACE INTO biz_offer_links (offer_id, account_id) VALUES (?,?)').bind(offer, str(p.account_id, 40)).run();
    }
    else await env.DB.prepare('DELETE FROM biz_offer_links WHERE offer_id = ?').bind(offer).run();
    return json({ ok: true });
  }
  const rows = (await env.DB.prepare(`SELECT o.id, o.sponsor, o.title, o.views, o.clicks, o.claims, o.sample, e.name event_name, l.account_id
    FROM tix_offers o LEFT JOIN tix_events e ON e.id = o.event_id LEFT JOIN biz_offer_links l ON l.offer_id = o.id ORDER BY o.sample, e.starts_at DESC, o.sort`).all()).results || [];
  return json({ offers: rows });
}

const ROUTES = {
  'login': login, 'mfa': mfaVerify, 'logout': logout, 'me': me, 'onboarded': onboarded, 'leads': leads, 'lead': leadUpdate, 'results': results,
  'offer': null, 'token': tokenInfo, 'password': setPassword, 'forgot': forgot, 'optin': optin,
  'admin/accounts': adminAccounts, 'admin/account': adminSaveAccount, 'admin/account/delete': adminDeleteAccount,
  'admin/user': adminUser, 'admin/subs': adminSubs, 'admin/assign': adminAssign, 'admin/offers': adminOffers,
};
const GETS = new Set(['offer', 'me', 'leads', 'results', 'token', 'admin/accounts', 'admin/subs', 'admin/offers']);

export async function route(c, path) {
  const fn = path === 'offer' ? (c.request.method === 'POST' ? offerSave : offerGet) : ROUTES[path];
  if (!fn) return json({ error: 'Not found' }, 404);
  const m = c.request.method;
  if (m !== 'POST' && !(m === 'GET' && GETS.has(path))) return json({ error: 'Method not allowed' }, 405);
  // Cookie-authenticated POSTs must come from our own pages.
  if (m === 'POST' && !path.startsWith('admin/')) {
    const o = c.request.headers.get('origin');
    if (o && new URL(o).host !== new URL(c.request.url).host) return json({ error: 'Bad origin' }, 403);
  }
  try { const r = await fn(c); r.headers.set('cache-control', 'no-store'); return r; }
  catch (e) { return json({ error: 'Something went wrong. Try again.' }, 500); }
}
