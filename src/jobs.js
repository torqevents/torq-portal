// Runs every minute (Cloudflare cron): sends scheduled emails that are due.
import { sendBatch } from './lib/server.js';

export async function runDueJobs(env) {
  if (!env.DB) return;
  const budget = { left: 40 };
  const due = await env.DB.prepare("SELECT id, payload FROM email_jobs WHERE status = 'pending' AND run_at <= ? ORDER BY run_at LIMIT 8").bind(new Date().toISOString()).all();
  for (const job of due.results || []) {
    if (budget.left <= 0) break;
    // Claim the job first so two timer runs can never send it twice.
    const claim = await env.DB.prepare("UPDATE email_jobs SET status = 'sending' WHERE id = ? AND status = 'pending'").bind(job.id).run();
    if (!claim.meta.changes) continue;
    let results = [];
    try { results = await sendBatch(env, JSON.parse(job.payload).messages || [], { budget }); }
    catch (e) { results = []; await env.DB.prepare("UPDATE email_jobs SET status = 'failed', result = ? WHERE id = ?").bind(String(e.message || e), job.id).run(); continue; }
    const stmts = results.map(x => env.DB.prepare("UPDATE email_log SET status = ?, resend_id = ?, error = ? WHERE resend_id = ? AND to_email = ? AND status = 'scheduled'")
      .bind(x.queued ? 'scheduled' : x.ok ? 'sent' : 'failed', x.id || null, x.error || null, 'job:' + job.id, x.to));
    stmts.push(env.DB.prepare("UPDATE email_jobs SET status = 'done', payload = '{}', result = ? WHERE id = ?").bind(`${results.filter(x => x.ok).length} sent`, job.id));
    await env.DB.batch(stmts);
  }
}
