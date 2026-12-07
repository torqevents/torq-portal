import { renderEmail, toText, fill } from './render.js';

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i;
export const clean = e => String(e || '').trim().toLowerCase();

// Only signed-in TorqEvents team members (a row in team_profiles) may send.
export async function requireTeam(request, env) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  // Team accounts must finish two-step sign-in (MFA) before they can send email.
  try {
    let b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const claims = JSON.parse(atob(b64));
    if (claims.aal !== 'aal2') return null;
  } catch { return null; }
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` } });
  if (!u.ok) return null;
  const user = await u.json();
  const p = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(user.id)}&select=*`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
  });
  if (!p.ok) return null;
  const rows = await p.json();
  const r = rows && rows[0];
  return r ? { id: user.id, name: r.name || user.email, email: r.email || user.email, role: r.role, admin: r.role === 'admin' || !!r.is_super, token } : null;
}

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function unsubscribeUrl(env, email) {
  const t = await hmac(env.UNSUBSCRIBE_SECRET || 'torq', clean(email));
  return `${env.PORTAL_URL}/unsubscribe?e=${encodeURIComponent(clean(email))}&t=${t}`;
}
export async function checkUnsubscribe(env, email, t) {
  return t && t === (await hmac(env.UNSUBSCRIBE_SECRET || 'torq', clean(email)));
}

export async function suppressedSet(env, emails) {
  if (!env.DB || !emails.length) return new Set();
  const out = new Set();
  for (let i = 0; i < emails.length; i += 90) {
    const chunk = emails.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT email FROM suppressions WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    (r.results || []).forEach(x => out.add(x.email));
  }
  return out;
}

// Builds one personalised email per recipient.
export async function buildMessage(env, { to, subject, body, data = {}, marketing, logoUrl, style = 'branded' }) {
  const d = { ...data };
  if (!d.first_name && d.name) d.first_name = String(d.name).trim().split(/\s+/)[0];
  if (!d.asset_base) d.asset_base = String(logoUrl || '').replace(/\/email\/logo\.png$/, '');
  const s = fill(subject, d).replace(/\s+/g, ' ').trim();
  const b = fill(body, d).replace(/^(Hi|Hey|Hello)\s+,/m, '$1,');
  const unsub = marketing ? await unsubscribeUrl(env, to) : null;
  const msg = {
    from: env.MAIL_FROM,
    to: [to],
    reply_to: env.MAIL_REPLY_TO,
    subject: s,
    html: renderEmail({ subject: s, body: b, style, preheader: (b.split('\n').map(l => l.trim()).find(l => l && !/^(hi|hey|hello)\b/i.test(l) && !/^(::|---|#|\[|!\[|-\s|\d+\.)/.test(l)) || '').replace(/[*\[\]()]/g, ''), assetBase: String(logoUrl || '').replace(/\/email\/logo\.png$/, ''), unsubscribeUrl: unsub, mailingAddress: env.MAILING_ADDRESS }),
    text: toText(b, { unsubscribeUrl: unsub }),
  };
  if (unsub) msg.headers = { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
  return msg;
}

// Sends through Resend's batch endpoint (100 per call). Each person gets their own email.
export async function sendBatch(env, messages) {
  const results = [];
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    const r = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(chunk),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      chunk.forEach(m => results.push({ to: m.to[0], ok: false, error: body.message || `Resend error ${r.status}` }));
    } else {
      const ids = body.data || [];
      chunk.forEach((m, j) => results.push({ to: m.to[0], ok: true, id: ids[j] && ids[j].id }));
    }
  }
  return results;
}

// Scheduled emails go out one by one (Resend's batch endpoint can't schedule).
// The portal sends scheduled lists in chunks of 40, so each request stays within Cloudflare's limits.
export async function sendScheduled(env, messages, when) {
  const results = [];
  for (const m of messages) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...m, scheduled_at: when }),
    });
    const body = await r.json().catch(() => ({}));
    results.push(r.ok ? { to: m.to[0], ok: true, id: body.id } : { to: m.to[0], ok: false, error: body.message || `Resend error ${r.status}` });
    if (r.status === 429) await new Promise(res => setTimeout(res, 1100));
  }
  return results;
}

export async function logResults(env, rows) {
  if (!env.DB || !rows.length) return;
  const stmt = env.DB.prepare('INSERT INTO email_log (sent_by, sent_by_email, to_email, subject, template, category, record_ref, status, resend_id, error, scheduled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  await env.DB.batch(rows.map(r => stmt.bind(r.sent_by || null, r.sent_by_email || null, r.to, r.subject || null, r.template || null, r.category || null, r.record_ref || null, r.status, r.resend_id || null, r.error || null, r.scheduled_at || null)));
}
