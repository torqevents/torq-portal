import { checkUnsubscribe, clean } from './lib/server.js';
import { esc } from './lib/render.js';

const page = (title, msg) => new Response(`<!doctype html><html><head><meta charset="utf-8"><link rel="icon" type="image/png" href="/favicon-32.png"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0908;color:#f3efe9;font:16px/1.6 Helvetica,Arial,sans-serif;text-align:center;padding:24px">
<div style="max-width:440px"><img src="/email/logo.png" alt="TorqEvents" width="180" style="margin-bottom:24px"><div style="height:3px;background:#e2222c;margin:0 auto 24px;width:60px"></div>
<h1 style="font-size:22px;margin:0 0 10px">${title}</h1><p style="color:#a39d95;margin:0">${msg}</p></div></body></html>`, { headers: { 'content-type': 'text/html;charset=utf-8' } });

async function handle({ request, env }) {
  const u = new URL(request.url);
  const email = clean(u.searchParams.get('e'));
  if (!email || !(await checkUnsubscribe(env, email, u.searchParams.get('t')))) return page('Link not valid', 'This unsubscribe link is incomplete. Reply to any TorqEvents email and we will remove you.');
  await env.DB.prepare('INSERT OR IGNORE INTO suppressions (email, reason) VALUES (?, ?)').bind(email, 'unsubscribed').run();
  return page("You're unsubscribed", `${esc(email)} won't receive TorqEvents promotional emails anymore. You'll still get emails about anything you apply for.`);
}
export const onRequestGet = handle;
export const onRequestPost = handle; // one-click unsubscribe from Gmail / Apple Mail
