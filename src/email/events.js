import { json } from '../lib/server.js';

// POST /api/email/events  (Resend webhook)
// When an email bounces or is marked as spam, the address goes on the do-not-send list
// so the portal never emails it again, and the email log shows what happened.
// Trust check: with RESEND_WEBHOOK_SECRET set, the Svix signature is verified; without it,
// the email is looked up in Resend by id, so a forged request cannot add anyone.

const HARD = { 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.suppressed': 'suppressed' };

function b64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }

async function svixOk(secret, headers, raw) {
  const id = headers.get('svix-id'), ts = headers.get('svix-timestamp'), sig = headers.get('svix-signature');
  if (!id || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${raw}`)));
  return sig.split(' ').some(s => s.split(',')[1] === want);
}

async function fromResend(env, emailId) {
  const r = await fetch(`https://api.resend.com/emails/${encodeURIComponent(emailId)}`, { headers: { authorization: `Bearer ${env.RESEND_API_KEY}` } });
  return r.ok ? r.json() : null;
}

export async function onRequestPost({ request, env }) {
  const raw = await request.text();
  let ev;
  try { ev = JSON.parse(raw); } catch { return json({ error: 'Bad request' }, 400); }
  const type = ev?.type, emailId = ev?.data?.email_id;
  if (!type || !emailId) return json({ ok: true, ignored: true });

  let to = [].concat(ev.data.to || []);
  if (env.RESEND_WEBHOOK_SECRET) {
    if (!(await svixOk(env.RESEND_WEBHOOK_SECRET, request.headers, raw))) return json({ error: 'Bad signature' }, 401);
  } else {
    const real = await fromResend(env, emailId);
    if (!real) return json({ error: 'Unknown email' }, 401);
    to = [].concat(real.to || []);
    // Only act on what Resend itself says happened.
    const last = real.last_event;
    if (HARD[type] && last && !['bounced', 'complained', 'suppressed'].includes(last)) return json({ ok: true, ignored: 'not confirmed' });
  }

  const status = HARD[type] || (type === 'email.delivery_delayed' ? 'delayed' : type === 'email.delivered' ? 'delivered' : null);
  if (!status) return json({ ok: true, ignored: true });
  const detail = ev.data.bounce?.message || ev.data.bounce?.subType || null;

  await env.DB.prepare("UPDATE email_log SET status = ?, error = COALESCE(?, error) WHERE resend_id = ? AND status NOT IN ('bounced','complained','suppressed')")
    .bind(status, detail, emailId).run();
  if (HARD[type]) {
    for (const e of to) {
      await env.DB.prepare('INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)').bind(String(e).trim().toLowerCase(), status).run();
    }
  }
  return json({ ok: true, status });
}
