// Sends through free email providers in order, moving to the next when one hits its limit.
// Every provider sends from the same address with the same Reply-To, so recipients see
// TorqEvents only and replies always go to support@torqevents.com.
// Limits are counted per UTC day in D1 (table provider_usage). Anything left when all are full
// is queued for the next day instead of being lost.

const PROVIDERS = [
  { id: 'resend',  key: 'RESEND_API_KEY',  day: 95,  month: 2900, cycleDay: 7, batch: 100 },
  { id: 'brevo',   key: 'BREVO_API_KEY',   day: 290, month: null, cycleDay: 1, batch: 90 },
  { id: 'smtp2go', key: 'SMTP2GO_API_KEY', day: 195, month: 980,  cycleDay: 1, batch: 1 },
];

const today = () => new Date().toISOString().slice(0, 10);
function cycleStart(cycleDay) {
  const d = new Date(), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = new Date(Date.UTC(y, d.getUTCDate() >= cycleDay ? m : m - 1, cycleDay));
  return start.toISOString().slice(0, 10);
}

async function used(env, p) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(CASE WHEN day = ? THEN n END),0) AS d, COALESCE(SUM(CASE WHEN day >= ? THEN n END),0) AS m FROM provider_usage WHERE provider = ?')
    .bind(today(), cycleStart(p.cycleDay), p.id).first();
  return { d: r?.d || 0, m: r?.m || 0 };
}
async function add(env, p, n) {
  if (n > 0) await env.DB.prepare('INSERT INTO provider_usage (provider, day, n) VALUES (?,?,?) ON CONFLICT(provider, day) DO UPDATE SET n = n + excluded.n').bind(p.id, today(), n).run();
}
async function markFull(env, p) {
  await env.DB.prepare('INSERT INTO provider_usage (provider, day, n) VALUES (?,?,?) ON CONFLICT(provider, day) DO UPDATE SET n = MAX(n, excluded.n)').bind(p.id, today(), p.day).run();
}

function parseFrom(from) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from || '');
  return m ? { name: m[1].replace(/^"|"$/g, ''), email: m[2] } : { name: '', email: from };
}

// Each returns { ok, id } | { ok:false, error, full? }  (full = provider is out of quota)
async function viaResend(env, msgs, retry = true) {
  const r = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(msgs),
  });
  const body = await r.json().catch(() => ({}));
  if (r.ok) return msgs.map((m, j) => ({ ok: true, id: body.data?.[j]?.id }));
  if (r.status === 429 && /rate_limit/i.test(body.name || '') && retry) { await new Promise(res => setTimeout(res, 1100)); return viaResend(env, msgs, false); }
  return msgs.map(() => ({ ok: false, full: r.status === 429, error: body.message || `Resend error ${r.status}` }));
}

async function viaBrevo(env, msgs) {
  const from = parseFrom(msgs[0].from);
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': String(env.BREVO_API_KEY).trim(), 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: from.name || 'TorqEvents', email: from.email },
      subject: msgs[0].subject, htmlContent: msgs[0].html, textContent: msgs[0].text || undefined,
      // One personalised version per person (each has its own body, subject and unsubscribe link in the footer).
      messageVersions: msgs.map(m => ({
        to: m.to.map(email => ({ email })), replyTo: { email: m.reply_to || from.email },
        subject: m.subject, htmlContent: m.html, textContent: m.text || undefined,
      })),
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (r.ok) { const ids = body.messageIds || [body.messageId]; return msgs.map((_, j) => ({ ok: true, id: 'brevo:' + (ids[j] || ids[0] || '') })); }
  const full = r.status === 429 || r.status === 402 || (r.status === 403 && /limit|credit|quota|not.*activated/i.test(body.message || ''));
  return msgs.map(() => ({ ok: false, full, error: `Brevo: ${body.message || r.status}` }));
}

async function viaSmtp2go(env, [m]) {
  const hdrs = [{ header: 'Reply-To', value: m.reply_to || parseFrom(m.from).email }]
    .concat(Object.entries(m.headers || {}).map(([header, value]) => ({ header, value })));
  const r = await fetch('https://api.smtp2go.com/v3/email/send', {
    method: 'POST',
    headers: { 'X-Smtp2go-Api-Key': String(env.SMTP2GO_API_KEY).trim(), 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: m.from, to: m.to, subject: m.subject, html_body: m.html, text_body: m.text || undefined, custom_headers: hdrs }),
  });
  const body = await r.json().catch(() => ({}));
  const d = body.data || {};
  if (r.ok && d.succeeded >= 1) return [{ ok: true, id: 'smtp2go:' + (d.email_id || '') }];
  const msg = d.error || d.failures?.[0] || body.message || r.status;
  const full = r.status === 429 || /limit|quota|exceed/i.test(String(msg));
  return [{ ok: false, full, error: `SMTP2GO: ${msg}` }];
}

const SEND = { resend: viaResend, brevo: viaBrevo, smtp2go: viaSmtp2go };

// Next UTC midnight + 2 minutes.
function tomorrow() { const d = new Date(); d.setUTCHours(24, 2, 0, 0); return d.toISOString(); }

// budget = outside requests this run may still make (Cloudflare caps them per run); share one across calls in the same run.
export async function sendVia(env, messages, { queueLeftovers = true, budget = { left: 40 }, only = null } = {}) {
  const results = new Array(messages.length);
  let pending = messages.map((_, i) => i), later = [];
  for (const p of PROVIDERS) {
    if (!pending.length) break;
    if (!env[p.key] || (only && p.id !== only)) continue;
    const u = env.DB ? await used(env, p) : { d: 0, m: 0 };
    let room = env.DB ? Math.max(0, Math.min(p.day - u.d, p.month == null ? Infinity : p.month - u.m)) : Infinity;
    const queue = [...pending], still = [];
    let full = false;
    while (queue.length) {
      if (full || room <= 0) { still.push(...queue); break; }
      if (budget.left <= 0) { later.push(...queue); break; }
      const idx = queue.splice(0, Math.min(p.batch, room));
      budget.left--;
      const out = await SEND[p.id](env, idx.map(k => messages[k]));
      let sent = 0;
      idx.forEach((k, j) => {
        const o = out[j];
        if (o.ok) { sent++; results[k] = { to: messages[k].to[0], ok: true, id: o.id, provider: p.id }; }
        else if (o.full) { full = true; still.push(k); }
        else results[k] = { to: messages[k].to[0], ok: false, error: o.error, provider: p.id };
      });
      room -= sent;
      if (env.DB) { await add(env, p, sent); if (full) await markFull(env, p); }
    }
    pending = still;
  }

  // Out of request budget for this run: try again in a minute. All providers full: try again tomorrow.
  const groups = [[later, new Date(Date.now() + 60_000).toISOString()], [pending, tomorrow()]];
  for (const [list, when] of groups) {
    if (!list.length) continue;
    if (queueLeftovers && env.DB && !only) {
      for (let i = 0; i < list.length; i += 50) {
        const idx = list.slice(i, i + 50), jobId = crypto.randomUUID();
        await env.DB.prepare('INSERT INTO email_jobs (id, run_at, payload, created_by) VALUES (?,?,?,?)')
          .bind(jobId, when, JSON.stringify({ messages: idx.map(k => messages[k]) }), 'auto-retry').run();
        idx.forEach(k => results[k] = { to: messages[k].to[0], ok: true, queued: true, id: 'job:' + jobId, scheduled_at: when });
      }
    } else {
      list.forEach(k => results[k] = { to: messages[k].to[0], ok: false, error: 'All email providers are at their daily limit. Try again after midnight UTC.' });
    }
  }
  if (!PROVIDERS.some(p => env[p.key])) messages.forEach((m, k) => results[k] = { to: m.to[0], ok: false, error: 'No email provider is set up.' });
  return results;
}

// For the portal: how much room is left today with each provider.
export async function providerStatus(env) {
  const out = [];
  for (const p of PROVIDERS) {
    if (!env[p.key]) { out.push({ provider: p.id, connected: false }); continue; }
    const u = env.DB ? await used(env, p) : { d: 0, m: 0 };
    out.push({ provider: p.id, connected: true, sent_today: u.d, daily_limit: p.day, sent_this_cycle: u.m, monthly_limit: p.month });
  }
  return out;
}
