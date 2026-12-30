// Careers onboarding for TorqEvents (Team Hub → Hiring).
import { assignStarter } from './trainings.js';
//
// The team picks a position (its saved contract setup fills in pay, commission, probation and duties),
// adjusts anything for this person, picks the documents, signs once for TorqEvents and sends one email.
// The new hire confirms a code sent to their email, then signs, fills in and uploads everything on their phone.
//
// - Only the job offer is built from the checkboxes. Every other legal document (NDA, non-compete, handbook,
//   contractor agreement, photo release, parent consent) is a fixed template: only names, role and dates change.
// - Signed documents are frozen when sent and fingerprinted with SHA-256; every step is logged with time, IP,
//   device and rough location (append-only).
// - Tax forms, the I-9 and ID photos are encrypted (AES-256-GCM). Only the super admin can view them, 8 seconds
//   at a time, and every view is logged. They are never sent back to the browser any other way.
// - When the documents are done, "Create team account" makes their Team Portal login with the permissions you pick
//   and emails them a branded link to set their password. Two-step sign-in is set up on their first sign-in.
import { json, requireTeam, buildMessage, sendBatch, logResults } from './lib/server.js';
import { seal, open } from './chat.js';

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const str = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
const first = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const ET = 'America/New_York';
const fmtET = (iso, o = { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) => iso ? new Date(iso).toLocaleString('en-US', { timeZone: ET, ...o }) + (o.hour ? ' ET' : '') : '';
const day = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
const portal = env => env.PORTAL_URL || 'https://portal.torqevents.com';
const money = v => '$' + Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const COMPANY = 'TORQ, LLC, doing business as TorqEvents';

/* ---------------- documents ---------------- */
// [title, mode, who it's usually for]. mode: sign | secure (encrypted form) | upload
export const DOCS = {
  offer: ['Job offer', 'sign', 'Their role, pay, probation and start date, built from your choices.'],
  contractor: ['Independent contractor agreement', 'sign', 'For contractors (1099). Fixed template.'],
  nda: ['Confidentiality agreement (NDA)', 'sign', 'Keeps sponsor, pricing and customer info private. Fixed template.'],
  noncompete: ['Non-compete & non-solicitation', 'sign', 'No competing car show business or poaching sponsors and staff for 12 months. Fixed template.'],
  handbook: ['Team handbook acknowledgment', 'sign', 'How we work and show-day rules. Fixed template.'],
  media: ['Photo & video release', 'sign', 'Lets TorqEvents use photos and video of them from shows. Fixed template.'],
  consent: ['Parent or guardian consent', 'sign', 'For anyone under 18. Their parent signs. Fixed template.'],
  w4: ['W-4 tax withholding', 'secure', 'For employees (W-2). Encrypted, 8-second view.'],
  w9: ['W-9 taxpayer info', 'secure', 'For contractors (1099). Encrypted, 8-second view.'],
  i9: ['I-9 work eligibility (Section 1)', 'secure', 'For employees (W-2). Encrypted, 8-second view.'],
  id: ['Photo ID', 'secure', 'Front and back of a driver’s license or ID. Encrypted, 8-second view.'],
  headshot: ['Headshot', 'upload', 'A clear photo for their staff badge and the team page.'],
};
const HIRE = { employee: 'Employee (W-2)', contractor: 'Independent contractor (1099)', volunteer: 'Volunteer' };
// Fields for the encrypted forms. [key, label, type, options]
export const FORMS = {
  w4: [['legal_name', 'Legal name', 'text'], ['ssn', 'Social Security number', 'ssn'], ['address', 'Home address', 'text'], ['filing', 'Filing status', 'select', ['Single or married filing separately', 'Married filing jointly', 'Head of household']], ['multiple_jobs', 'Do you have more than one job, or does your spouse work?', 'select', ['No', 'Yes']], ['dependents', 'Dependents amount (Step 3), if any', 'text'], ['other_income', 'Other income (Step 4a), if any', 'text'], ['deductions', 'Deductions (Step 4b), if any', 'text'], ['extra', 'Extra withholding per paycheck (Step 4c), if any', 'text']],
  w9: [['legal_name', 'Name (as shown on your tax return)', 'text'], ['business_name', 'Business name, if different', 'text'], ['tax_class', 'Federal tax classification', 'select', ['Individual / sole proprietor', 'Single-member LLC', 'C corporation', 'S corporation', 'Partnership', 'Other']], ['address', 'Address', 'text'], ['tin_type', 'Taxpayer ID type', 'select', ['Social Security number', 'Employer ID number (EIN)']], ['tin', 'Taxpayer ID number', 'ssn']],
  i9: [['legal_name', 'Legal name (first, middle initial, last)', 'text'], ['other_names', 'Other last names used, if any', 'text'], ['address', 'Home address', 'text'], ['dob', 'Date of birth', 'date'], ['ssn', 'Social Security number', 'ssn'], ['phone', 'Phone', 'text'], ['status', 'I attest that I am', 'select', ['A citizen of the United States', 'A noncitizen national of the United States', 'A lawful permanent resident', 'A noncitizen authorized to work']], ['auth_number', 'If permanent resident or authorized to work: USCIS A-number, I-94 or passport number', 'text'], ['auth_expires', 'Work authorization expiration date, if any', 'date']],
};
const CERT = { w4: 'Under penalties of perjury, I declare that this information is, to the best of my knowledge and belief, true, correct and complete.', w9: 'Under penalties of perjury, I certify that the taxpayer ID number shown is my correct number and that I am a U.S. person (including a U.S. resident alien).', i9: 'I am aware that federal law provides for imprisonment and/or fines for false statements, or the use of false documents, in connection with the completion of this form. I attest, under penalty of perjury, that this information is true and correct.' };

export function payLines(T) {
  const P = T.pay || {}, out = [];
  if (P.unpaid != null) return ['This is an unpaid volunteer role. You won’t receive wages or commission. TorqEvents may provide show access, meals or merch as a thank-you.'];
  if (P.hourly != null) out.push(`${money(P.hourly)} per hour for time clocked in the TORQ Team Hub.`);
  if (P.show != null) out.push(`${money(P.show)} for each show you work, start to finish.`);
  if (P.stipend != null) out.push(`A flat ${money(P.stipend)} ${esc(T.stipend_per || 'per month')}.`);
  if (P.commission != null) out.push(`${P.commission || 0}% commission on each lead you convert to a paying TorqEvents sponsor, based on the amount TorqEvents collects from that sponsor and paid after the sponsor’s payment clears.`);
  if (P.lead != null) out.push(`${money(P.lead)} for each qualified lead you bring in that TorqEvents accepts.`);
  if (P.bonus != null) out.push(`A ${money(P.bonus)} bonus for each sponsor you sign.`);
  return out.length ? out : ['Pay to be agreed in writing with TorqEvents.'];
}
const doc = (title, body, p) => `<article class="tq-doc"><style>
.tq-doc{font:15px/1.6 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:40px 46px}
.tq-doc .hd{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:3px solid #e2222c;padding-bottom:14px;margin-bottom:20px}.tq-doc .hd img{height:28px}.tq-doc .hd span{font-size:12px;color:#555;text-align:right}
.tq-doc h1{font-size:25px;line-height:1.2;margin:0 0 4px}.tq-doc .sub{color:#555;margin:0 0 18px}.tq-doc h2{font-size:12.5px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:22px 0 6px}
.tq-doc ul,.tq-doc ol{margin:6px 0;padding-left:20px}.tq-doc li{margin:4px 0}.tq-doc .ft{margin-top:26px;padding-top:10px;border-top:1px solid #ddd;font-size:12px;color:#666;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
@media(max-width:600px){.tq-doc{padding:22px 16px}.tq-doc h1{font-size:21px}}</style>
<div class="hd"><img src="${p.origin}/brand/torq-logo-black.png" alt="TorqEvents"><span>${esc(p.name)}<br>Issued ${esc(p.issued)}</span></div><h1>${title}</h1>${body}
<div class="ft"><span>${COMPANY}</span><span>support@torqevents.com · +1 470-935-1840</span></div></article>`;

export function renderHireDoc(kind, p, T) {
  const name = esc(p.name), role = esc(T.role || p.role || 'team member'), start = esc(day(T.start) || 'the start date agreed with TorqEvents');
  const kindName = HIRE[p.hire_type] || 'team member';
  if (kind === 'offer') {
    const vol = p.hire_type === 'volunteer';
    const pr = T.probation && T.probation.on ? `<h2>Probation</h2><p>The first <b>${esc(T.probation.weeks || '2')} weeks</b> are a probation period. Either side can end the role during probation with notice in writing.${T.probation.after ? ' ' + esc(T.probation.after) : ''}${T.probation.rate ? ` After probation, TorqEvents may raise this to <b>${esc(T.probation.rate)}</b>, confirmed in writing.` : ''}</p>` : '';
    return doc(vol ? 'Volunteer offer' : 'Job offer', `<p class="sub">${role} · ${esc(kindName)}</p>
<p>Dear ${name},</p><p>${COMPANY} (“TorqEvents”) is happy to offer you the ${vol ? 'volunteer ' : ''}role of <b>${role}</b>, starting <b>${start}</b>, as ${p.hire_type === 'employee' ? 'an employee' : p.hire_type === 'contractor' ? 'an independent contractor' : 'a volunteer'}.</p>
${T.duties ? `<h2>What you’ll do</h2><p style="white-space:pre-wrap">${esc(T.duties)}</p>` : ''}${T.hours ? `<h2>Schedule</h2><p>${esc(T.hours)}</p>` : ''}
<h2>${vol ? 'Pay' : 'Your pay'}</h2><ul>${payLines(T).map(x => `<li>${x}</li>`).join('')}</ul>${!vol && T.sched ? `<p>Payment schedule: ${esc(T.sched)}.</p>` : ''}
${pr}<h2>Good to know</h2><ul><li>This role is at will: either side can end it at any time with notice in writing.</li><li>This offer depends on you signing the other documents TorqEvents sent with it.</li>${p.hire_type === 'contractor' ? '<li>As a contractor you handle your own taxes. TorqEvents sends a 1099 each year.</li>' : ''}</ul>
${T.notes ? `<h2>Other details</h2><p style="white-space:pre-wrap">${esc(T.notes)}</p>` : ''}
<p>Sign below to accept this offer. Welcome to the team.</p>`, p);
  }
  if (kind === 'contractor') return doc('Independent contractor agreement', `<p class="sub">Between ${COMPANY} and ${name}</p>
<p>TorqEvents engages ${name} (“Contractor”) as an independent contractor for the role of <b>${role}</b>, starting ${start}.</p><ol>
<li><b>Independent contractor.</b> Contractor is not an employee. Contractor controls how the work is done, may use their own tools and equipment, and is free to do other work that doesn’t conflict with their agreements with TorqEvents.</li>
<li><b>Pay.</b> Contractor is paid as set out in their job offer. Contractor is responsible for their own taxes. TorqEvents provides a Form 1099 where required. Contractor doesn’t receive employee benefits.</li>
<li><b>Expenses.</b> Contractor pays their own expenses unless TorqEvents agrees in writing to cover one in advance.</li>
<li><b>Work product.</b> Content, materials and lists Contractor creates for TorqEvents belong to TorqEvents.</li>
<li><b>Ending the agreement.</b> Either side may end this agreement at any time with notice in writing. TorqEvents pays for work completed through the end date, as set out in the job offer.</li>
<li><b>Other agreements.</b> Contractor’s confidentiality, non-compete and handbook agreements with TorqEvents also apply.</li>
<li><b>Law.</b> This agreement is governed by the laws of the State of Georgia.</li></ol>`, p);
  if (kind === 'nda') return doc('Confidentiality agreement (NDA)', `<p class="sub">Between ${COMPANY} and ${name}</p>
<p>${name} (“you”) will have access to private TorqEvents information as ${role}. You agree to the following.</p><ol>
<li><b>Confidential information</b> means anything about TorqEvents that isn’t public, including sponsor and vendor names and contacts before they’re announced, sponsorship pricing and agreements, customer, attendee and vehicle-owner information, finances, plans for shows and venues, logins, and the content of the TORQ portal and Team Hub.</li>
<li><b>What you’ll do.</b> Use confidential information only for your TorqEvents work, keep it private, don’t share your logins, and don’t copy it to personal accounts or devices except as TorqEvents allows.</li>
<li><b>What isn’t covered.</b> Information that is already public through no fault of yours, that you knew before working with TorqEvents, or that you are required by law to share (and if so, you’ll tell TorqEvents first when the law allows).</li>
<li><b>When you leave.</b> You’ll return or delete TorqEvents information and give back any badges, gear and access.</li>
<li><b>How long.</b> This applies while you work with TorqEvents and for 3 years after, and for trade secrets for as long as they stay trade secrets.</li>
<li><b>Remedies.</b> Sharing confidential information could cause TorqEvents harm that money can’t fix, so TorqEvents may ask a court to stop it, in addition to other remedies.</li>
<li><b>Law.</b> This agreement is governed by the laws of the State of Georgia.</li></ol>`, p);
  if (kind === 'noncompete') return doc('Non-compete & non-solicitation agreement', `<p class="sub">Between ${COMPANY} and ${name}</p>
<p>In exchange for the role of ${role}, access to TorqEvents’ sponsors, pricing and plans, and the pay described in your job offer, you agree to the following during your work with TorqEvents and for <b>12 months</b> after it ends:</p><ol>
<li><b>No competing shows.</b> You won’t own, run, or work in a role like yours for a car show or automotive event business that competes with TorqEvents within 50 miles of Atlanta, Georgia.</li>
<li><b>No poaching sponsors.</b> You won’t try to get any TorqEvents sponsor, vendor or venue you worked with, or learned about through TorqEvents, to sponsor or work with a competing show, or to reduce their business with TorqEvents.</li>
<li><b>No poaching the team.</b> You won’t try to get TorqEvents team members or volunteers to leave TorqEvents to work for a competing show.</li>
<li><b>If a part is too broad.</b> If a court finds any part of this agreement too broad, it may narrow it so that the rest still applies.</li>
<li><b>Law.</b> This agreement is governed by the laws of the State of Georgia, including the Georgia Restrictive Covenants Act.</li></ol>`, p);
  if (kind === 'handbook') return doc('Team handbook acknowledgment', `<p class="sub">${name} · ${role}</p><ol>
<li><b>Show up ready.</b> Be on time for your shift, in TorqEvents black, and check in with your lead.</li>
<li><b>Guests first.</b> Treat every guest, sponsor and car owner with respect.</li>
<li><b>Keep it private.</b> Never share sponsor prices, numbers or plans publicly.</li>
<li><b>Safety.</b> Walking pace around show cars. No revving, burnouts or stunts. Guests stay clear of moving cars.</li>
<li><b>Social media.</b> Tag TorqEvents, and ask before posting behind-the-scenes content.</li>
<li><b>Use the Team Hub.</b> Clock in and out, check your schedule and tasks, and keep sponsor work logged.</li>
<li><b>Problems.</b> Get your lead or an admin. Don’t argue with guests.</li>
<li><b>Zero tolerance.</b> No harassment, discrimination, alcohol or drugs while working.</li></ol>
<p>By signing, ${name} confirms they’ve read these rules and will follow them. TorqEvents may update the handbook and will tell the team when it does.</p>`, p);
  if (kind === 'media') return doc('Photo & video release', `<p class="sub">${name}</p>
<p>${name} gives ${COMPANY} permission to take, use and share photos, video and audio of them made at TorqEvents shows and team events, in TorqEvents marketing, social media, the website and sponsor materials, without payment. TorqEvents owns those photos and videos. This permission can be withdrawn in writing for future use, but not for anything already published.</p>`, p);
  if (kind === 'consent') return doc('Parent or guardian consent', `<p class="sub">For ${name}</p>
<p>I am the parent or legal guardian of ${name}. I give permission for them to take part in TorqEvents shows as ${role}. I have read the documents TorqEvents sent, including the team handbook and the photo & video release, and I agree to them on behalf of my child. I can be reached at the phone number I provide below in an emergency.</p>`, p);
  return '';
}
const FORM_TITLE = k => DOCS[k][0];

/* ---------------- helpers ---------------- */
function who(request) { const cf = request.cf || {}; return { ip: request.headers.get('cf-connecting-ip') || '', ua: (request.headers.get('user-agent') || '').slice(0, 300), geo: [cf.city, cf.region, cf.country].filter(Boolean).join(', ') }; }
async function log(env, packet, docId, event, request, actor, detail) {
  const w = request ? who(request) : { ip: '', ua: '', geo: '' };
  await run(env, 'INSERT INTO hire_events (packet_id, doc_id, at, event, actor, ip, ua, geo, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', packet, docId || null, now(), event, actor || null, w.ip || null, w.ua || null, w.geo || null, detail || null);
}
async function mail(env, to, name, subject, body, ref, by) {
  try {
    const m = await buildMessage(env, { to, subject, body, data: { name }, logoUrl: `${portal(env)}/email/logo.png` });
    const res = await sendBatch(env, [m]);
    await logResults(env, res.map(x => ({ sent_by: by ? by.id : null, sent_by_email: by ? by.email : 'system', to: x.to, subject: m.subject, template: 'onboarding', category: 'Careers', record_ref: ref, status: x.ok ? 'sent' : 'failed', resend_id: x.id, error: x.error }))).catch(() => {});
    return res[0] || {};
  } catch (e) { return { ok: false, error: e.message }; }
}
const sigOk = s => typeof s === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s) && s.length > 1500 && s.length < 300000;
const link = (env, t) => `${portal(env)}/onboarding#t=${t}`;
async function newToken(env, packetId, days) { const t = rand(24); await run(env, 'INSERT INTO hire_tokens (token_hash, packet_id, expires) VALUES (?, ?, ?)', await sha(t), packetId, new Date(Date.now() + days * 864e5).toISOString()); return t; }
async function sbFetch(env, token, path) { const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` } }); return r.ok ? r.json() : null; }
// Who can do what: careers reviewers can send documents; only the super admin sees sensitive documents.
async function rights(env, me) {
  const [prof, perms] = await Promise.all([sbFetch(env, me.token, `team_profiles?id=eq.${encodeURIComponent(me.id)}&select=is_super,role`),
    fetch(`${env.SUPABASE_URL}/rest/v1/rpc/torq_my_perms`, { method: 'POST', headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${me.token}`, 'content-type': 'application/json' }, body: '{}' }).then(r => r.ok ? r.json() : null).catch(() => null)]);
  const sup = !!(prof && prof[0] && prof[0].is_super);
  const p = perms || {};
  return { super: sup, review: sup || me.admin || p['careers.review'] === true, manageTeam: sup || me.admin };
}
async function packetOut(env, p, rt) {
  const docs = await all(env, 'SELECT id, kind, title, mode, status, signer_name, signer_role, done_at, files FROM hire_docs WHERE packet_id = ? ORDER BY sort', p.id);
  return { id: p.id, app_id: p.app_id, name: p.name, email: p.email, role: p.role, hire_type: p.hire_type, under18: !!p.under18, due: p.due, status: p.status, created_at: p.created_at, created_by_name: p.created_by_name, completed_at: p.completed_at, account_id: p.account_id, terms: J(p.terms, {}),
    docs: docs.map(d => ({ id: d.id, kind: d.kind, title: d.title, mode: d.mode, status: d.status, signer_name: d.signer_name, signer_role: d.signer_role, done_at: d.done_at, files: d.mode === 'upload' && d.files ? J(d.files, []).length : undefined })), can_view_sensitive: rt.super };
}
const dur = ms => { const t = Math.max(0, Math.round(ms / 1000)); return t >= 60 ? `${Math.floor(t / 60)} min ${t % 60} s` : `${t} s`; };
async function readFor(env, docId, T) { const o = await first(env, "SELECT at FROM hire_events WHERE doc_id = ? AND event = 'opened' ORDER BY id DESC LIMIT 1", docId); return o ? ` · had the document open for ${dur(Date.parse(T) - Date.parse(o.at))} before signing` : ''; }
const sigWord = m => m === 'typed' ? 'typed and adopted a signature' : 'drew signature';
const sigBlocks = (p, d, hint) => `<section style="font:15px/1.6 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:0 46px 30px"><h2 style="font-size:12.5px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:0 0 12px">Signatures</h2><div style="display:flex;gap:28px;flex-wrap:wrap">
${[['For TorqEvents', p.torq_name, p.torq_title, p.torq_sig, p.torq_signed_at, p.torq_sig_method], [d.kind === 'consent' ? 'Parent or guardian' : esc(p.name), d.signer_name, d.signer_role, d.sig, d.done_at, d.sig_method]].map(([w, n, t, s, at, sm]) => `<div style="flex:1;min-width:230px"><div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#777">${w}</div><div style="height:80px;border-bottom:1.5px solid #111;display:flex;align-items:flex-end">${s ? `<img src="${s}" alt="Signature" style="max-height:76px;max-width:100%">` : `<span style="color:#aaa;font-size:13px;padding-bottom:6px">${hint ? (w === 'For TorqEvents' ? hint[0] : hint[1]) : 'Not signed yet'}</span>`}</div><div style="margin-top:6px"><b>${esc(n || '')}</b>${t ? ', ' + esc(t) : ''}</div><div style="font-size:12px;color:#555">${at && w !== 'For TorqEvents' ? `<div style="font-size:11.5px;color:#555">Signed for this document only, “${esc(d.title || '')}”.</div>` : ''}${at ? (sm === 'typed' ? 'Typed signature, adopted by the signer · signed ' : 'Signed ') + esc(fmtET(at)) : ''}</div></div>`).join('')}</div></section>`;
async function cert(env, p, d) {
  const ev = await all(env, 'SELECT * FROM hire_events WHERE packet_id = ? AND (doc_id IS NULL OR doc_id = ?) ORDER BY id', p.id, d.id);
  const ok = d.doc_html && (await sha(d.doc_html)) === d.doc_hash;
  const N = { account: 'Team account', opened: 'Document opened', sent: 'Sent to the new hire', torq_signed: 'Signed by TorqEvents', viewed: 'Opened by the new hire', code_sent: 'Email code sent', code_ok: 'Email code confirmed', signed: 'Signed by the new hire', completed: 'All documents finished', reminded: 'Reminder sent', voided: 'Cancelled' };
  return `<section style="font:13px/1.55 'Helvetica Neue',Arial,sans-serif;color:#111;background:#fff;max-width:760px;margin:0 auto;padding:20px 46px 36px;border-top:1px dashed #ccc"><h2 style="font-size:12.5px;letter-spacing:.12em;text-transform:uppercase;color:#e2222c;margin:0 0 8px">Certificate of completion</h2>${d.status === 'done' ? `<p style="margin:0 0 10px"><b>Completed ${esc(fmtET(d.done_at))}.</b> Signed by TorqEvents and ${esc(d.signer_name || 'the signer')}, confirmed as recorded below.</p>` : ''}
  <p style="margin:0 0 10px">Document fingerprint (SHA-256): <code style="font-size:11px;word-break:break-all">${esc(d.doc_hash || '')}</code><br>${ok ? '<span style="color:#16794b;font-weight:700">✓ Unchanged since it was sent.</span>' : '<span style="color:#b42318;font-weight:700">This document doesn’t match its fingerprint.</span>'}</p>
  <table style="width:100%;border-collapse:collapse">${ev.map(e => `<tr><td style="padding:6px 8px 6px 0;border-bottom:1px solid #eee;white-space:nowrap;vertical-align:top">${esc(fmtET(e.at))}</td><td style="padding:6px 0;border-bottom:1px solid #eee"><b>${esc(N[e.event] || e.event)}</b>${e.actor ? ' · ' + esc(e.actor) : ''}${e.detail ? ' · ' + esc(e.detail) : ''}<br><span style="color:#666">${[e.ip ? 'IP ' + e.ip : '', e.geo, e.ua ? e.ua.slice(0, 140) : ''].filter(Boolean).map(esc).join(' · ')}</span></td></tr>`).join('')}</table></section>`;
}
function cleanTerms(t) {
  const pay = {}; Object.entries(t.pay || {}).forEach(([k, v]) => { if (['unpaid', 'hourly', 'show', 'stipend', 'commission', 'lead', 'bonus'].includes(k)) pay[k] = str(v, 20).replace(/[^0-9.]/g, ''); });
  const pr = t.probation || {};
  return { role: str(t.role, 100), start: str(t.start, 10), pay, stipend_per: str(t.stipend_per, 30), sched: str(t.sched, 60), duties: str(t.duties, 1500), hours: str(t.hours, 200), notes: str(t.notes, 1500),
    probation: { on: !!pr.on, weeks: str(pr.weeks, 3).replace(/\D/g, ''), rate: str(pr.rate, 60), after: str(pr.after, 300) } };
}


/* Creates the new hire's Team Hub login (Supabase) and team profile, and returns a set-your-password link. */
async function makeAccount(env, p, o) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) return { error: 'The portal’s Supabase service key is missing.' };
  const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json' };
  const email = p.email, name = o.name || p.name;
  let userId = null;
  const cr = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users`, { method: 'POST', headers: H, body: JSON.stringify({ email, email_confirm: true, password: rand(24), user_metadata: { name } }) });
  if (cr.ok) userId = (await cr.json()).id;
  else {
    // They already have a login (for example, a half-finished earlier attempt). Find it and finish the job.
    const ex = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?email=eq.${encodeURIComponent(email)}&select=id`, { headers: H }).then(r => r.ok ? r.json() : []);
    if (ex[0]) userId = ex[0].id;
    else {
      for (let page = 1; page <= 5 && !userId; page++) {
        const lu = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: H }).then(r => r.ok ? r.json() : {});
        const users = lu.users || []; const hit = users.find(u => String(u.email || '').toLowerCase() === email.toLowerCase());
        if (hit) userId = hit.id; if (users.length < 200) break;
      }
      if (!userId) return { error: 'Couldn’t create their login: ' + (await cr.text()).slice(0, 160) };
    }
  }
  // If they were removed before, switch their login back on.
  await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: 'PUT', headers: H, body: JSON.stringify({ ban_duration: 'none' }) }).catch(() => {});
  // team_profiles roles are 'admin' or 'reviewer' (a regular team member).
  const row = { id: userId, email, name, role: o.role === 'admin' ? 'admin' : 'reviewer', group_id: o.group_id || null, perms: o.perms || {} };
  const up = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles`, { method: 'POST', headers: { ...H, prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(row) });
  if (!up.ok) return { error: 'Couldn’t save their team profile: ' + (await up.text()).slice(0, 160) };
  if (p.id) await run(env, 'UPDATE hire_packets SET account_id = ? WHERE id = ?', userId, p.id);
  try { await assignStarter(env, userId, name, p.role); } catch (e) {} // Getting started trainings, plus the ones for their role
  const gl = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/generate_link`, { method: 'POST', headers: H, body: JSON.stringify({ type: 'recovery', email, redirect_to: `${portal(env)}/?welcome=1` }) });
  const gj = gl.ok ? await gl.json() : {};
  return { id: userId, link: gj.action_link || (gj.properties && gj.properties.action_link) || '' };
}
const welcomeText = (env, link, email) => `Hi {{first_name}},\n\n${email ? 'Thanks for signing your TorqEvents documents. You’re officially on the team.\n\n' : ''}You can now log in to our HR portal, the **TorqEvents Team Hub**, with the email you used when you applied${email ? ` (**${email}**)` : ''}. That’s where you’ll complete your trainings and find your schedule, tasks and messages.\n\n${link ? `[Set your password](${link})\n\nThis link works once. If it expires, use “Forgot password” on the sign-in page.` : `[Open the Team Hub](${portal(env)}/hub) and use “Forgot password” to set your password.`}\n\nAfter you set your password, you’ll **turn on two-step sign-in** with an authenticator app (like Google Authenticator or Microsoft Authenticator). It’s required for everyone on the team and keeps TorqEvents’ information safe.\n\nThen open **Trainings** in the Team Hub to get started.\n\nBest regards,\nThe TorqEvents Team`;

// "Forgot password" on the sign-in page: if the email is on the team, send one branded set-password email.
// Always answers the same way so nobody can test which emails are on the team. At most one email per person every 10 minutes.
async function forgot(ctx) {
  const { request, env } = ctx;
  const body = await request.json().catch(() => ({}));
  const email = str(body.email, 160).toLowerCase();
  const ok = json({ ok: true });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !env.SUPABASE_SERVICE_ROLE_KEY) return ok;
  const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' };
  const pr = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?email=eq.${encodeURIComponent(email)}&select=id,name`, { headers: H }).then(r => r.ok ? r.json() : []);
  const t = pr[0]; if (!t) return ok;
  const key = 'forgot:' + t.id;
  const last = await first(env, 'SELECT at FROM hire_forgot WHERE k = ?', key).catch(() => null);
  if (last && Date.now() - new Date(last.at).getTime() < 10 * 60000) return ok;
  await run(env, 'INSERT INTO hire_forgot (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at', key, now()).catch(() => {});
  const gl = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/generate_link`, { method: 'POST', headers: H, body: JSON.stringify({ type: 'recovery', email, redirect_to: `${portal(env)}/?welcome=1` }) });
  const gj = gl.ok ? await gl.json() : {};
  const link = gj.action_link || (gj.properties && gj.properties.action_link) || '';
  if (link) await mail(env, email, t.name || '', 'Reset your TorqEvents Team Hub password', `Hi {{first_name}},\n\nSomeone asked to reset the password for your TorqEvents Team Hub account. If that was you, use the button below.\n\n[Set a new password](${link})\n\nThis link works once and expires in about an hour. If you didn’t ask for this, you can ignore this email. Your password stays the same.\n\nBest regards,\nThe TorqEvents Team`, key, null);
  return ok;
}
/* ---------------- routes ---------------- */
export async function route(ctx, path) {
  const { request, env } = ctx;
  if (path === 'public/forgot' && request.method === 'POST') { try { return await forgot(ctx); } catch (e) { return json({ ok: true }); } }
  if (path.startsWith('public/')) { try { return await pub(ctx, path.slice(7)); } catch (e) { return json({ error: 'Something went wrong. Try again in a moment.' }, 500); } }
  const me = await requireTeam(request, env);
  if (!me) return json({ error: 'Please sign in to the TORQ portal again.' }, 401);
  const rt = await rights(env, me);
  if (!rt.review) return json({ error: 'You don’t have access to hiring. Ask Wali to switch on “Move & decide on applications” for you.', no_access: true }, 403);
  const url = new URL(request.url), method = request.method, origin = url.origin;
  const body = method === 'GET' ? {} : await request.json().catch(() => ({}));
  const T = now();
  try {
    if (path === 'boot') {
      const positions = await all(env, 'SELECT * FROM hire_positions ORDER BY title');
      const packets = await all(env, "SELECT * FROM hire_packets WHERE status != 'void' ORDER BY created_at DESC LIMIT 500");
      const out = []; for (const p of packets) out.push(await packetOut(env, p, rt));
      return json({ me: { id: me.id, name: me.name, super: rt.super, manage_team: rt.manageTeam }, docs: DOCS, forms: Object.fromEntries(Object.keys(FORMS).map(k => [k, FORMS[k].map(f => f[1])])), hire_types: HIRE, positions: positions.map(x => ({ ...x, terms: J(x.terms, {}), docs: J(x.docs, []) })), packets: out });
    }
    // Saved contract setups per position
    if (path === 'position' && method === 'POST') {
      const title = str(body.title, 100); if (!title) return json({ error: 'Give the position a name.' }, 400);
      const id = str(body.id, 60) || 'pos-' + uid().slice(0, 8);
      await run(env, 'INSERT INTO hire_positions (id, title, hire_type, terms, docs, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, hire_type = excluded.hire_type, terms = excluded.terms, docs = excluded.docs, updated_by = excluded.updated_by, updated_at = excluded.updated_at',
        id, title, HIRE[body.hire_type] ? body.hire_type : 'contractor', JSON.stringify(cleanTerms(body.terms || {})), JSON.stringify((body.docs || []).filter(k => DOCS[k])), me.name, T);
      return json({ id });
    }
    if (path === 'position/delete' && method === 'POST') { await run(env, 'DELETE FROM hire_positions WHERE id = ?', str(body.id, 60)); return json({ ok: true }); }
    // Preview one document exactly as it will be sent
    if (path === 'preview' && method === 'POST') {
      const kind = str(body.kind, 20); if (!DOCS[kind] || DOCS[kind][1] !== 'sign') return json({ html: '' });
      const terms = cleanTerms(body.terms || {});
      const nm = str(body.name, 100) || 'New hire';
      const pv = { name: nm, torq_name: str(body.torq_name, 100) || me.name, torq_title: str(body.torq_title, 80) };
      return json({ html: renderHireDoc(kind, { name: nm, role: terms.role, hire_type: body.hire_type, origin, issued: fmtET(T, { month: 'long', day: 'numeric', year: 'numeric' }) }, terms) + sigBlocks(pv, { kind, signer_name: kind === 'consent' ? '' : nm }, ['You draw this when you click “Sign and send”', kind === 'consent' ? 'Their parent or guardian signs here' : `${esc(nm.split(' ')[0])} draws their signature here`]) });
    }
    // Send: TorqEvents signs once, documents are frozen and fingerprinted, one email goes out.
    if (path === 'send' && method === 'POST') {
      const a = body.app || {}, email = str(a.email, 160).toLowerCase(), name = str(a.name, 100);
      if (!str(a.id, 80) || !name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'This applicant needs a name and email first.' }, 400);
      const kinds = [...new Set((body.docs || []).filter(k => DOCS[k]))];
      if (!kinds.length) return json({ error: 'Pick at least one document.' }, 400);
      if (!sigOk(body.signature)) return json({ error: 'Draw your signature for TorqEvents.' }, 400);
      const hire = HIRE[body.hire_type] ? body.hire_type : 'contractor', terms = cleanTerms({ ...(body.terms || {}), role: (body.terms || {}).role || a.job_title });
      await run(env, "UPDATE hire_packets SET status = 'void', voided_at = ? WHERE app_id = ? AND status IN ('sent','in_progress')", T, a.id);
      const pid = uid(), w = who(request), issued = fmtET(T, { month: 'long', day: 'numeric', year: 'numeric' });
      await run(env, "INSERT INTO hire_packets (id, app_id, name, email, role, hire_type, under18, terms, due, status, created_by, created_by_name, created_at, torq_name, torq_title, torq_sig, torq_signed_at, torq_sig_method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?)",
        pid, str(a.id, 80), name, email, terms.role, hire, body.under18 ? 1 : 0, JSON.stringify(terms), str(body.due, 10) || null, me.id, me.name, T, str(body.torq_name, 100) || me.name, str(body.torq_title, 80) || null, body.signature, T, body.torq_sig_method === 'typed' ? 'typed' : 'drawn');
      const order = Object.keys(DOCS);
      for (const k of kinds.sort((x, y) => order.indexOf(x) - order.indexOf(y))) {
        const html = DOCS[k][1] === 'sign' ? renderHireDoc(k, { name, role: terms.role, hire_type: hire, origin, issued }, terms) : null;
        await run(env, 'INSERT INTO hire_docs (id, packet_id, kind, title, mode, doc_html, doc_hash, status, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', uid(), pid, k, DOCS[k][0], DOCS[k][1], html, html ? await sha(html) : null, 'requested', order.indexOf(k));
      }
      await log(env, pid, null, 'torq_signed', request, `${str(body.torq_name, 100) || me.name} (${me.email})`, (body.torq_sig_method === 'typed' ? 'Typed and adopted a signature' : 'Drew signature') + ' for TorqEvents and applied it to each of these documents: ' + kinds.filter(k => DOCS[k][1] === 'sign').map(k => DOCS[k][0]).join(', '));
      const t = await newToken(env, pid, 30);
      const r = await mail(env, email, name, `Welcome to TorqEvents: finish your onboarding`,
        `Hi {{first_name}},\n\nWelcome to the TorqEvents team. To get you set up as **${terms.role}**, please finish these${body.due ? ` by **${day(body.due)}**` : ''}:\n\n${kinds.map(k => `- ${DOCS[k][0]}`).join('\n')}\n\nIt takes about 10 minutes on your phone. You’ll confirm it’s you with a code we email you, then sign and upload everything in one place.\n\n[Finish my onboarding](${link(env, t)})\n\nYour information is encrypted. Only TorqEvents’ CEO can view sensitive details like tax forms and ID.\n\nQuestions? Reply to this email.\n\nBest regards,\nThe TorqEvents Team`, 'onboarding:' + pid, me);
      await log(env, pid, null, 'sent', null, email, r.ok === false ? 'Email failed: ' + (r.error || '') : kinds.length + ' documents');
      return json({ ok: true, id: pid, emailed: r.ok !== false });
    }
    if (path === 'remind' && method === 'POST') {
      const p = await first(env, "SELECT * FROM hire_packets WHERE id = ? AND status IN ('sent','in_progress')", str(body.id, 60));
      if (!p) return json({ error: 'Nothing to remind them about.' }, 400);
      const t = await newToken(env, p.id, 30);
      await mail(env, p.email, p.name, 'Reminder: finish your TorqEvents onboarding', `Hi {{first_name}},\n\nJust a reminder to finish your TorqEvents onboarding documents.\n\n[Finish my onboarding](${link(env, t)})\n\nBest regards,\nThe TorqEvents Team`, 'onboarding:' + p.id, me);
      await log(env, p.id, null, 'reminded', null, p.email);
      return json({ ok: true });
    }
    if (path === 'void' && method === 'POST') {
      await run(env, "UPDATE hire_packets SET status = 'void', voided_at = ? WHERE id = ?", T, str(body.id, 60));
      await run(env, 'DELETE FROM hire_tokens WHERE packet_id = ?', str(body.id, 60));
      await log(env, str(body.id, 60), null, 'voided', request, me.name);
      return json({ ok: true });
    }
    // A signed document with its certificate (never the sensitive ones)
    if (path === 'doc') {
      const d = await first(env, "SELECT * FROM hire_docs WHERE id = ? AND mode = 'sign'", url.searchParams.get('id') || '');
      if (!d) return json({ error: 'Document not found.' }, 404);
      const p = await first(env, 'SELECT * FROM hire_packets WHERE id = ?', d.packet_id);
      return json({ html: d.doc_html + sigBlocks(p, d) + (d.status === 'done' ? await cert(env, p, d) : '') });
    }
    // Sensitive documents: only the super admin, 8 seconds, every view logged.
    if (path === 'reveal' && method === 'POST') {
      const d = await first(env, "SELECT * FROM hire_docs WHERE id = ? AND mode IN ('secure','upload') AND status = 'done'", str(body.id, 60));
      if (!d) return json({ error: 'Not submitted yet.' }, 404);
      if (d.mode === 'secure' && !rt.super) return json({ error: 'Only Wali can view sensitive documents.' }, 403);
      await log(env, d.packet_id, d.id, 'viewed_sensitive', request, `${me.name} (${me.email})`, d.mode === 'secure' ? 'Viewed for 8 seconds' : 'Viewed');
      const fields = d.data ? J(await open(env, d.data), {}) : {};
      const files = []; for (const f of J(d.files, [])) files.push({ name: f.name, type: f.type, data: await open(env, f.data) });
      return json({ kind: d.kind, title: d.title, seconds: d.mode === 'secure' ? 8 : 0, labels: FORMS[d.kind] ? Object.fromEntries(FORMS[d.kind].map(f => [f[0], f[1]])) : {}, fields, files, signer: d.signer_name, done_at: d.done_at });
    }
    if (path === 'views') {
      const rows = await all(env, "SELECT e.at, e.actor, e.ip, e.geo, d.title FROM hire_events e JOIN hire_docs d ON d.id = e.doc_id WHERE e.packet_id = ? AND e.event = 'viewed_sensitive' ORDER BY e.id DESC", url.searchParams.get('packet') || '');
      return json({ views: rows });
    }
    // Create their Team Portal account with permissions, and email a branded link to set their password.
    // Add anyone to the team from Team & permissions: makes (or reuses) their login and emails them a set-password link.
    if (path === 'team-add' && method === 'POST') {
      if (!rt.manageTeam) return json({ error: 'Only admins can add team members.' }, 403);
      const email = str(body.email, 160).toLowerCase(), name = str(body.name, 100);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return json({ error: 'Add their name and a valid email.' }, 400);
      const perms = {}; Object.entries(body.perms || {}).forEach(([k, v]) => { if (/^[a-z]+\.[a-z]+$/.test(k)) perms[k] = !!v; });
      const r = await makeAccount(env, { id: null, email, name }, { name, role: body.role === 'admin' && rt.super ? 'admin' : 'reviewer', group_id: str(body.group_id, 60) || null, perms });
      if (r.error) return json({ error: r.error }, r.status || 500);
      const res = await mail(env, email, name, 'Your TorqEvents team account is ready', welcomeText(env, r.link), 'team:' + r.id, me);
      return json({ ok: true, id: r.id, emailed: res.ok !== false && !res.error });
    }
    // Copy a one-time set-password link for someone already on the team, to text them yourself. No email is sent.
    if (path === 'setup-link' && method === 'POST') {
      if (!rt.manageTeam) return json({ error: 'Only admins can make setup links.' }, 403);
      if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'The portal’s Supabase service key is missing.' }, 500);
      const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' };
      const id = str(body.id, 60);
      const pr = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}&select=email,name,role,is_super`, { headers: H }).then(r => r.ok ? r.json() : []);
      const t = pr[0]; if (!t || !t.email) return json({ error: 'Couldn’t find that team member.' }, 404);
      if (t.is_super) return json({ error: 'Setup links can’t be made for the super admin account.' }, 403);
      if (t.role === 'admin' && !rt.super) return json({ error: 'Only Wali can make a setup link for another admin.' }, 403);
      const gl = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/generate_link`, { method: 'POST', headers: H, body: JSON.stringify({ type: 'recovery', email: t.email, redirect_to: `${portal(env)}/?welcome=1` }) });
      const gj = gl.ok ? await gl.json() : {};
      const link = gj.action_link || (gj.properties && gj.properties.action_link) || '';
      if (!link) return json({ error: 'Couldn’t make a link right now. Try again in a minute.' }, 502);
      return json({ link, name: t.name, email: t.email });
    }
    // Remove someone from the team right away: their team profile goes and their login is switched off. Undo puts both back.
    if ((path === 'team-remove' || path === 'team-restore') && method === 'POST') {
      if (!rt.manageTeam) return json({ error: 'Only admins can remove team members.' }, 403);
      if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'The portal’s Supabase service key is missing.' }, 500);
      const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' };
      if (path === 'team-remove') {
        const id = str(body.id, 60);
        if (!id || id === me.id) return json({ error: 'You can’t remove yourself.' }, 400);
        const pr = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}&select=*`, { headers: H }).then(r => r.ok ? r.json() : []);
        const t = pr[0]; if (!t) return json({ ok: true, gone: true });
        if (t.is_super) return json({ error: 'The super admin can’t be removed.' }, 403);
        if (t.role === 'admin' && !rt.super) return json({ error: 'Only Wali can remove another admin.' }, 403);
        const del = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { ...H, prefer: 'return=representation' } });
        if (!del.ok) return json({ error: 'Couldn’t remove them: ' + (await del.text()).slice(0, 160) }, 500);
        await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', headers: H, body: JSON.stringify({ ban_duration: '876000h' }) }).catch(() => {});
        return json({ ok: true, removed: t });
      }
      const t = body.row || {}; const id = str(t.id, 60);
      if (!id || t.is_super) return json({ error: 'Nothing to undo.' }, 400);
      const row = { id, email: str(t.email, 160), name: str(t.name, 100), role: t.role === 'admin' && rt.super ? 'admin' : 'reviewer', group_id: t.group_id || null, perms: t.perms || {} };
      const up = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles`, { method: 'POST', headers: { ...H, prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(row) });
      if (!up.ok) return json({ error: 'Couldn’t undo: ' + (await up.text()).slice(0, 160) }, 500);
      await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', headers: H, body: JSON.stringify({ ban_duration: 'none' }) }).catch(() => {});
      return json({ ok: true });
    }
    // Edit someone's name, sign-in email or job title. Changing the email changes how they sign in, right away.
    // Everything the Team Hub shows on someone's profile: their hiring paperwork status and trainings.
    // No sensitive details (tax forms, ID, SSN) — those stay behind the 8-second viewer in Hiring.
    if (path === 'team-profile' && method === 'GET') {
      if (!rt.manageTeam) return json({ error: 'Only admins can open team profiles.' }, 403);
      const id = str(url.searchParams.get('id'), 60), email = str(url.searchParams.get('email'), 160).toLowerCase();
      const pk = email ? await first(env, 'SELECT id, role, hire_type, status, created_at, completed_at, created_by_name FROM hire_packets WHERE lower(email) = ? AND voided_at IS NULL ORDER BY created_at DESC LIMIT 1', email) : null;
      const docs = pk ? await all(env, 'SELECT title, kind, status, done_at FROM hire_docs WHERE packet_id = ? ORDER BY sort', pk.id) : [];
      const train = await all(env, 'SELECT training_id, assigned_at, assigned_by_name, due, done_at FROM hub_training WHERE user_id = ?', id).catch(() => []);
      const seen = await first(env, 'SELECT seen_at FROM hub_people WHERE id = ?', id).catch(() => null);
      return json({ hire: pk ? { ...pk, docs } : null, trainings: train, seen_at: seen && seen.seen_at });
    }
    if (path === 'team-edit' && method === 'POST') {
      if (!rt.manageTeam) return json({ error: 'Only admins can edit team members.' }, 403);
      if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'The portal’s Supabase service key is missing.' }, 500);
      const H = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'content-type': 'application/json' };
      const id = str(body.id, 60);
      const pr = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}&select=*`, { headers: H }).then(r => r.ok ? r.json() : []);
      const t = pr[0]; if (!t) return json({ error: 'Couldn’t find that team member.' }, 404);
      if (t.is_super && !rt.super) return json({ error: 'Only Wali can edit the super admin account.' }, 403);
      if (t.role === 'admin' && !rt.super && id !== me.id) return json({ error: 'Only Wali can edit another admin.' }, 403);
      const name = str(body.name ?? t.name, 100), email = str(body.email ?? t.email, 160).toLowerCase();
      if (!name) return json({ error: 'Add their name.' }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'That email doesn’t look right.' }, 400);
      const emailChanged = email !== String(t.email || '').toLowerCase();
      if (emailChanged) {
        const taken = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?email=eq.${encodeURIComponent(email)}&select=id`, { headers: H }).then(r => r.ok ? r.json() : []);
        if (taken.some(x => x.id !== id)) return json({ error: 'Someone on the team already uses that email.' }, 409);
        const au = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PUT', headers: H, body: JSON.stringify({ email, email_confirm: true }) });
        if (!au.ok) { const j = await au.json().catch(() => ({})); return json({ error: 'Couldn’t change their sign-in email: ' + (j.msg || j.message || j.error_description || au.status) }, 400); }
      }
      const patch = { name, email };
      if (body.title !== undefined) patch.title = str(body.title, 80);
      let up = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: H, body: JSON.stringify(patch) });
      if (!up.ok && patch.title !== undefined) { delete patch.title; up = await fetch(`${env.SUPABASE_URL}/rest/v1/team_profiles?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', headers: H, body: JSON.stringify(patch) }); }
      if (!up.ok) return json({ error: 'Couldn’t save: ' + (await up.text()).slice(0, 160) }, 500);
      await run(env, 'UPDATE hub_people SET name = ?, email = ? WHERE id = ?', name, email, id).catch(() => {});
      await run(env, 'UPDATE sales_leads SET owner_name = ? WHERE owner_id = ?', name, id).catch(() => {});
      return json({ ok: true, name, email, title: patch.title, email_changed: emailChanged });
    }
    if (path === 'account' && method === 'POST') {
      if (!rt.manageTeam) return json({ error: 'Only admins can create team accounts.' }, 403);
      if (!env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: 'The portal’s Supabase service key is missing.' }, 500);
      const p = await first(env, 'SELECT * FROM hire_packets WHERE id = ?', str(body.packet, 60));
      if (!p) return json({ error: 'Send their documents first.' }, 400);
      if (p.account_id) return json({ error: 'They already have a team account. Change what they can see in Team & permissions.' }, 409);
      const perms = {}; Object.entries(body.perms || {}).forEach(([k, v]) => { if (/^[a-z]+\.[a-z]+$/.test(k)) perms[k] = !!v; });
      const r = await makeAccount(env, p, { name: str(body.name, 100) || p.name, role: body.role === 'admin' && rt.super ? 'admin' : 'member', group_id: str(body.group_id, 60) || null, perms });
      if (r.error) return json({ error: r.error }, r.status || 500);
      await mail(env, p.email, p.name, 'Your TorqEvents team account is ready', welcomeText(env, r.link), 'onboarding:' + p.id, null);
      await log(env, p.id, null, 'account', request, me.name, 'Team account created');
      const userId = r.id;
      return json({ ok: true, user_id: userId });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) { return json({ error: e.message || 'Something went wrong.' }, 500); }
}

/* ---------------- the new hire's page: /api/onboard/public/... ---------------- */
async function pub(ctx, path) {
  const { request, env } = ctx;
  const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
  const t = request.method === 'GET' ? new URL(request.url).searchParams.get('t') : body.t;
  const row = t && t.length > 20 ? await first(env, 'SELECT * FROM hire_tokens WHERE token_hash = ?', await sha(t)) : null;
  const p = row && row.expires > now() ? await first(env, 'SELECT * FROM hire_packets WHERE id = ?', row.packet_id) : null;
  if (!p || p.status === 'void') return json({ error: p ? 'These documents were replaced or cancelled by TorqEvents. Check your email for the newest link.' : 'This link has expired or isn’t valid. Ask TorqEvents for a new one.' }, 404);
  const verified = p.code_verified_at && Date.now() - new Date(p.code_verified_at).getTime() < 45 * 60000;
  const docs = async () => (await all(env, 'SELECT id, kind, title, mode, status, done_at, signer_name FROM hire_docs WHERE packet_id = ? ORDER BY sort', p.id)).map(d => ({ ...d, fields: d.mode === 'secure' && FORMS[d.kind] ? FORMS[d.kind].map(f => ({ key: f[0], label: f[1], type: f[2], options: f[3] })) : null, cert: CERT[d.kind] || null }));
  if (path === 'view') {
    await log(env, p.id, null, 'viewed', request, p.email);
    return json({ name: p.name, role: p.role, due: p.due, status: p.status, verified: !!verified, email_hint: p.email.replace(/^(.).*?(@.*)$/, '$1•••$2'), docs: await docs() });
  }
  if (path === 'code' && request.method === 'POST') {
    if ((p.codes_sent || 0) >= 10) return json({ error: 'Too many codes sent. Reply to the TorqEvents email for help.' }, 429);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    await run(env, 'UPDATE hire_packets SET code_hash = ?, code_expires = ?, code_tries = 0, codes_sent = COALESCE(codes_sent,0) + 1 WHERE id = ?', await sha(p.id + ':' + code), new Date(Date.now() + 10 * 60000).toISOString(), p.id);
    await mail(env, p.email, p.name, `${code} is your TorqEvents onboarding code`, `Hi {{first_name}},\n\nYour code to finish your TorqEvents onboarding is:\n\n# ${code}\n\nIt works for 10 minutes. If you didn’t ask for this, you can ignore this email.\n\nThe TorqEvents Team`, 'onboarding:' + p.id, null);
    await log(env, p.id, null, 'code_sent', request, p.email);
    return json({ ok: true });
  }
  if (path === 'verify' && request.method === 'POST') {
    if (!p.code_hash || p.code_expires < now()) return json({ error: 'That code expired. Send a new one.' }, 400);
    if ((p.code_tries || 0) >= 5) return json({ error: 'Too many tries. Send a new code.' }, 429);
    if (await sha(p.id + ':' + str(body.code, 6)) !== p.code_hash) { await run(env, 'UPDATE hire_packets SET code_tries = COALESCE(code_tries,0) + 1 WHERE id = ?', p.id); return json({ error: 'That code isn’t right. Check your email and try again.' }, 400); }
    await run(env, 'UPDATE hire_packets SET code_verified_at = ?, code_hash = NULL WHERE id = ?', now(), p.id);
    await log(env, p.id, null, 'code_ok', request, p.email);
    return json({ ok: true });
  }
  if (!verified) return json({ error: 'Confirm the code from your email first.', need_code: true }, 401);
  const d = body.doc ? await first(env, 'SELECT * FROM hire_docs WHERE id = ? AND packet_id = ?', str(body.doc, 60), p.id) : null;
  if (path === 'doc') {
    const x = await first(env, "SELECT * FROM hire_docs WHERE id = ? AND packet_id = ? AND mode = 'sign'", new URL(request.url).searchParams.get('doc') || '', p.id);
    if (!x) return json({ error: 'Document not found.' }, 404);
    if (x.status !== 'done') await log(env, p.id, x.id, 'opened', request, p.email);
    return json({ html: x.doc_html + sigBlocks(p, x, ['', 'You’ll draw your signature below']) });
  }
  if (!d) return json({ error: 'Document not found.' }, 404);
  if (d.status === 'done') return json({ error: 'You already finished this one.' }, 400);
  const w = who(request), T = now();
  if (path === 'sign' && request.method === 'POST' && d.mode === 'sign') {
    if (!body.consent) return json({ error: 'Tick the box to agree to sign electronically.' }, 400);
    if (!sigOk(body.signature)) return json({ error: 'Draw your signature first.' }, 400);
    const sm = 'drawn'; // new hires must draw their signature; only TorqEvents may type
    const nm = str(body.name, 100); if (nm.length < 3) return json({ error: 'Type your full name.' }, 400);
    if ((await sha(d.doc_html)) !== d.doc_hash) return json({ error: 'This document can’t be signed right now. Contact TorqEvents.' }, 409);
    const extra = d.kind === 'consent' ? str(body.phone, 40) : '';
    await run(env, "UPDATE hire_docs SET status = 'done', sig_method = '${sm}', signer_name = ?, signer_role = ?, sig = ?, done_at = ?, ip = ?, ua = ?, geo = ?, data = ? WHERE id = ?", nm, d.kind === 'consent' ? 'Parent or guardian' + (extra ? ' · ' + extra : '') : str(body.title, 80) || null, body.signature, T, w.ip, w.ua, w.geo, extra ? await seal(env, JSON.stringify({ phone: extra })) : null, d.id);
    await log(env, p.id, d.id, 'signed', request, `${nm} (${p.email})`, `Signed this document only (“${d.title}”, fingerprint ${String(d.doc_hash).slice(0, 12)}…): typed name, ${sigWord(sm)}, ticked “agree to sign electronically”${await readFor(env, d.id, T)}`);
  } else if (path === 'form' && request.method === 'POST' && d.mode === 'secure' && FORMS[d.kind]) {
    const f = {}; for (const [k, label, type, opts] of FORMS[d.kind]) { let v = str((body.fields || {})[k], 300); if (type === 'ssn') v = v.replace(/[^0-9-]/g, ''); if (type === 'select' && v && !opts.includes(v)) v = ''; f[k] = v; }
    const need = { w4: ['legal_name', 'ssn', 'address', 'filing'], w9: ['legal_name', 'tax_class', 'address', 'tin'], i9: ['legal_name', 'address', 'dob', 'status'] }[d.kind] || [];
    const miss = need.filter(k => !f[k]); if (miss.length) return json({ error: 'Fill in: ' + miss.map(k => FORMS[d.kind].find(x => x[0] === k)[1]).join(', ') }, 400);
    if (d.kind !== 'w9' && f.ssn && f.ssn.replace(/\D/g, '').length !== 9) return json({ error: 'A Social Security number has 9 digits.' }, 400);
    if (!body.consent || !sigOk(body.signature)) return json({ error: 'Tick the box and draw your signature.' }, 400);
    const sm = 'drawn'; // new hires must draw their signature; only TorqEvents may type
    await run(env, "UPDATE hire_docs SET status = 'done', sig_method = '${sm}', signer_name = ?, sig = ?, data = ?, done_at = ?, ip = ?, ua = ?, geo = ? WHERE id = ?", f.legal_name, body.signature, await seal(env, JSON.stringify(f)), T, w.ip, w.ua, w.geo, d.id);
    await log(env, p.id, d.id, 'signed', request, `${f.legal_name} (${p.email})`, `Submitted and signed this form only (“${d.title}”), ${sigWord(sm)}${await readFor(env, d.id, T)}`);
  } else if (path === 'upload' && request.method === 'POST' && (d.mode === 'upload' || d.kind === 'id')) {
    const files = (Array.isArray(body.files) ? body.files : []).slice(0, 3);
    if (!files.length) return json({ error: 'Add a photo first.' }, 400);
    const out = [];
    for (const f of files) {
      const type = str(f.type, 40), data = String(f.data || '');
      if (!/^(image\/(jpeg|png|webp|heic)|application\/pdf)$/.test(type) || !/^[A-Za-z0-9+/=]+$/.test(data)) return json({ error: 'Upload a photo or PDF.' }, 400);
      if (data.length > 1400000) return json({ error: 'That file is too big. Try a smaller photo.' }, 400);
      out.push({ name: str(f.name, 120), type, data: await seal(env, data) });
    }
    await run(env, "UPDATE hire_docs SET status = 'done', files = ?, done_at = ?, ip = ?, ua = ?, geo = ? WHERE id = ?", JSON.stringify(out), T, w.ip, w.ua, w.geo, d.id);
    await log(env, p.id, d.id, 'signed', request, p.email, `Uploaded ${out.length} file${out.length === 1 ? '' : 's'} (encrypted)`);
  } else return json({ error: 'Not found' }, 404);
  // All done? Tell the team and the new hire.
  const left = await first(env, "SELECT COUNT(*) AS n FROM hire_docs WHERE packet_id = ? AND status != 'done'", p.id);
  if (left.n === 0) {
    await run(env, "UPDATE hire_packets SET status = 'complete', completed_at = ? WHERE id = ?", T, p.id);
    await log(env, p.id, null, 'completed', null, null);
    // Their Team Hub login is made now with basic access (schedule, tasks, trainings, messages). Admins add more in Team & permissions.
    let acc = { id: p.account_id, link: '' };
    if (!p.account_id) { try { acc = await makeAccount(env, p, { role: 'member', perms: {} }); } catch (e) { acc = { error: e.message }; } }
    if (acc.error) {
      await log(env, p.id, null, 'account', null, 'System', 'Couldn’t create their team account automatically: ' + acc.error);
      await mail(env, p.email, p.name, 'You’re all set: onboarding complete', `Hi {{first_name}},\n\nThanks for signing your TorqEvents documents. We’ll email you your Team Hub login next, where you’ll complete your trainings.\n\nBest regards,\nThe TorqEvents Team`, 'onboarding:' + p.id, null);
    } else {
      if (!p.account_id) await log(env, p.id, null, 'account', null, 'System', 'Team account created automatically with basic access');
      await mail(env, p.email, p.name, 'Welcome to TorqEvents: log in to the Team Hub', welcomeText(env, p.account_id ? '' : acc.link, p.email), 'onboarding:' + p.id, null);
    }
    if (env.TEAM_ALERT_TO) await mail(env, env.TEAM_ALERT_TO, '', `${p.name} finished their onboarding documents`, `Hi,\n\n**${p.name}** (${p.role}) finished all their onboarding documents.${acc.error ? ' Their team account couldn’t be made automatically, so create it from Hiring.' : ' Their Team Hub login was made with basic access, and they got an email to log in and start their trainings. Give them the tools for their role in Team & permissions.'}\n\n[Open Hiring in the Team Hub](${portal(env)}/hub#/hiring)\n\nThe TorqEvents Team`, 'onboarding:' + p.id, null);
  } else if (p.status === 'sent') await run(env, "UPDATE hire_packets SET status = 'in_progress' WHERE id = ?", p.id);
  return json({ ok: true, docs: await docs(), complete: left.n === 0 });
}
