/* TorqEvents email kit — shared by every portal tool and public form.
   TorqMail.compose(opts)  opens the branded preview / schedule / send window
   TorqMail.notify(kind, { id, email })  sends the automatic "we got it" email after a public form submit */
(function () {
  const API = '/api/email';
  let cache = null;

  function token() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (/^sb-.*-auth-token$/.test(k)) {
          const v = JSON.parse(localStorage.getItem(k));
          const t = v && (v.access_token || (v.currentSession && v.currentSession.access_token));
          if (t) return t;
        }
      }
    } catch (e) {}
    return null;
  }

  async function api(path, body, method) {
    const r = await fetch(API + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (token() || '') },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  }

  async function templates() {
    if (!cache) cache = await api('/templates');
    return cache;
  }


  /* ---- Time zones: schedule in US time when you're travelling ---- */
  const MY_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
  const US_TZ = /^(America\/(New_York|Detroit|Indiana\/.+|Kentucky\/.+|Chicago|Menominee|North_Dakota\/.+|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Yakutat|Nome|Adak|Metlakatla|Puerto_Rico)|Pacific\/Honolulu|US\/.+|EST5EDT|CST6CDT|MST7MDT|PST8PDT)$/;
  const IN_US = US_TZ.test(MY_TZ);
  const ZONES = [['America/New_York', 'Eastern (Atlanta)'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific']];
  const tzShort = (tz, d) => { try { return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(d || new Date()).find(x => x.type === 'timeZoneName').value; } catch (e) { return tz; } };
  const cityOf = tz => tz.split('/').pop().replace(/_/g, ' ');
  // Offset (ms) of a time zone from UTC at a given instant.
  function tzOffset(ms, tz) {
    const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value);
    return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
  }
  // "2027-01-10T09:00" read as wall-clock time in tz -> Date.
  function wallToDate(v, tz) {
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); if (!m) return null;
    const guess = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
    let t = guess - tzOffset(guess, tz); t = guess - tzOffset(t, tz);
    return new Date(t);
  }
  // Date -> "YYYY-MM-DDTHH:MM" wall-clock time in tz (for <input type=datetime-local>).
  function dateToWall(d, tz) { return new Date(d.getTime() + tzOffset(d.getTime(), tz)).toISOString().slice(0, 16); }
  const fmtIn = (d, tz) => d.toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtDate = d => { const x = new Date(String(d).length <= 10 ? d + 'T12:00:00' : d); return isNaN(x) ? String(d) : x.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function parseRecipients(text) {
    // Accepts one per line, commas, or "Name <email>"; also CSV pasted from a spreadsheet.
    const out = [], seen = new Set();
    String(text || '').split(/[\n;,]+/).forEach(part => {
      const m = part.match(/([^\s<>"',;]+@[^\s<>"',;]+\.[a-z]{2,})/i);
      if (!m) return;
      const email = m[1].toLowerCase();
      if (seen.has(email)) return;
      seen.add(email);
      const name = part.replace(m[0], '').replace(/[<>"]/g, '').trim();
      out.push(name ? { email, name } : { email });
    });
    return out;
  }

  const CSS = `
.tm-bg{position:fixed;inset:0;z-index:99999;background:rgba(5,4,4,.78);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:18px;font-family:Manrope,Inter,system-ui,sans-serif}
.tm{width:min(1180px,100%);height:min(860px,100%);background:#0f0d0c;border:1px solid #2a2622;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;color:#f3efe9;box-shadow:0 30px 80px rgba(0,0,0,.6)}
.tm-inline{position:static;background:none;backdrop-filter:none;padding:0;display:block}.tm-inline .tm{height:auto;min-height:760px;width:100%}
.tm-top{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #2a2622;background:#141210}
.tm-top h3{margin:0;font:700 16px Sora,Manrope,sans-serif;letter-spacing:.02em;flex:1}.tm-top h3 span{color:#e2222c}
.tm-x{background:none;border:0;color:#a39d95;font-size:26px;cursor:pointer;line-height:1}
.tm-main{flex:1;display:grid;grid-template-columns:minmax(320px,440px) 1fr;min-height:0}
.tm-ed{padding:16px 18px;overflow:auto;border-right:1px solid #2a2622;display:flex;flex-direction:column;gap:12px}
.tm-pv{background:#0a0908;display:flex;flex-direction:column;min-height:0}
.tm-pvh{padding:10px 16px;border-bottom:1px solid #2a2622;font:600 12px Manrope,system-ui,sans-serif;color:#a39d95;display:flex;gap:10px;align-items:center}
.tm-pvh b{color:#f3efe9;font-weight:600}.tm-pvh .sp{flex:1}
.tm-dev{display:flex;gap:4px}.tm-dev button{background:#1b1816;border:1px solid #2a2622;color:#a39d95;border-radius:6px;padding:4px 9px;font:600 11px Manrope,system-ui,sans-serif;cursor:pointer}.tm-dev button.on{color:#fff;border-color:#e2222c}
.tm-frame{flex:1;display:flex;justify-content:center;overflow:auto;padding:16px}
.tm-frame iframe{border:0;background:#f3f1ee;width:100%;max-width:680px;height:100%;min-height:560px;border-radius:8px;transition:max-width .2s}
.tm-frame.mobile iframe{max-width:390px}
.tm label{display:block;font:700 11px Manrope,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#a39d95;margin:0 0 6px}
.tm input,.tm select,.tm textarea{width:100%;box-sizing:border-box;background:#1b1816;border:1px solid #2a2622;border-radius:8px;color:#f3efe9;padding:10px 12px;font:14px/1.5 Manrope,Inter,sans-serif;outline:none}
.tm textarea{resize:vertical}.tm input:focus,.tm select:focus,.tm textarea:focus{border-color:#e2222c;box-shadow:0 0 0 3px rgba(226,34,44,.18)}
.tm-body{min-height:260px;font-family:"JetBrains Mono",ui-monospace,monospace!important;font-size:13px!important}
.tm-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.tm-hint{font:12px/1.5 Manrope,sans-serif;color:#7d776f;margin:4px 0 0}.tm-hint code{color:#f3efe9;background:#1b1816;padding:1px 5px;border-radius:4px}
.tm-chip{display:inline-flex;align-items:center;gap:6px;background:#1b1816;border:1px solid #2a2622;border-radius:999px;padding:4px 10px;font:600 12px Manrope,system-ui,sans-serif;color:#f3efe9}
.tm-tag{font:700 10px Manrope,system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;padding:3px 8px;border-radius:999px;background:rgba(226,34,44,.14);color:#ff6b72}
.tm-foot{display:flex;align-items:center;gap:10px;padding:12px 18px;border-top:1px solid #2a2622;background:#141210;flex-wrap:wrap}
.tm-foot .sp{flex:1}
.tm-sw{display:flex;background:#1b1816;border:1px solid #2a2622;border-radius:8px;padding:3px}
.tm-sw button{background:none;border:0;color:#a39d95;padding:7px 12px;border-radius:6px;font:700 12px Manrope,system-ui,sans-serif;cursor:pointer}.tm-sw button.on{background:#2a2622;color:#fff}
.tm-btn{border:0;border-radius:8px;padding:11px 18px;font:700 14px Manrope,system-ui,sans-serif;cursor:pointer;letter-spacing:.02em}
.tm-go{background:#e2222c;color:#fff}.tm-go:disabled{opacity:.5;cursor:default}.tm-ghost{background:#1b1816;color:#f3efe9;border:1px solid #2a2622}
.tm-msg{font:600 13px Manrope,system-ui,sans-serif}.tm-msg.err{color:#ff6b72}.tm-msg.ok{color:#4ade80}
.tm-when{width:auto!important}
.tm-sched{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.tm-tz{width:auto!important;padding:8px 10px}.tm-tzinfo{font-size:11.5px;color:#a39d95;flex-basis:100%}.tm-away{color:#ffb547;font-weight:800;margin-right:4px}
.tb{background:#1b1816;border:1px solid #2a2622;border-radius:12px;margin-bottom:10px;overflow:hidden}.tb:hover{border-color:#3a3530}
.tb-h{display:flex;align-items:center;gap:8px;padding:8px 10px 8px 12px;border-bottom:1px solid #2a2622;font:800 10.5px Manrope,system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#a39d95}
.tb-h i{font-style:normal;color:#e2222c;font-size:13px}.tb-h .sp{flex:1}
.tb-h button{background:none;border:0;color:#6f6962;cursor:pointer;font-size:14px;padding:2px 6px;border-radius:6px}.tb-h button:hover{color:#f3efe9;background:#2a2622}
.tb-b{padding:10px 12px;display:grid;gap:8px}
.tb input,.tb textarea{background:#141210!important}
.tb-img{display:flex;gap:10px;align-items:center}.tb-img img{width:88px;height:64px;object-fit:cover;border-radius:8px;background:#0a0908;flex:none}
.tb-up{background:#2a2622;border:1px dashed #3a3530;color:#f3efe9;border-radius:8px;padding:8px 12px;font:700 12px Manrope,system-ui,sans-serif;cursor:pointer;white-space:nowrap}.tb-up:hover{border-color:#e2222c}
.tb-prod{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}
.tb-pi{background:#141210;border:1px solid #2a2622;border-radius:10px;padding:8px;display:grid;gap:6px;position:relative}
.tb-pi img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;background:#0a0908;cursor:pointer}
.tb-pi .x{position:absolute;top:12px;right:12px;width:24px;height:24px;border-radius:50%;background:rgba(0,0,0,.7);border:0;color:#fff;cursor:pointer}
.tb-pi input{padding:7px 9px!important;font-size:12.5px!important}
.tb-add{display:flex;flex-wrap:wrap;gap:6px;padding:10px;border:1px dashed #3a3530;border-radius:12px}
.tb-add span{width:100%;font:800 10.5px Manrope,system-ui,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#6f6962}
.tb-add button{background:#141210;border:1px solid #2a2622;color:#f3efe9;border-radius:999px;padding:6px 11px;font:700 12px Manrope,system-ui,sans-serif;cursor:pointer}.tb-add button:hover{border-color:#e2222c;color:#fff}
.tb-note{color:#a39d95;font-size:12.5px}
@media(max-width:860px){.tm-main{grid-template-columns:1fr}.tm-ed{border-right:0;border-bottom:1px solid #2a2622}.tm{height:100%}.tm-frame iframe{min-height:480px}}
`;

  function injectCss() {
    if (document.getElementById('tm-css')) return;
    const s = document.createElement('style'); s.id = 'tm-css'; s.textContent = CSS; document.head.appendChild(s);
  }

  /**
   * opts: {
   *   title, template, subject, body, marketing,
   *   recipients: [{ email, name, ...fields }], editableRecipients: bool,
   *   fields: { event_name, event_date, ... }, record_ref, mount (element for inline use),
   *   onSent(result)
   * }
   */
  async function compose(opts) {
    opts = opts || {};
    injectCss();
    if (!token()) { alert('Please sign in to the TORQ portal first.'); return; }

    const wrap = document.createElement('div');
    wrap.className = 'tm-bg' + (opts.mount ? ' tm-inline' : '');
    wrap.innerHTML = `<div class="tm"><div class="tm-top"><h3>${esc(opts.title || 'Send email')} <span>·</span> TorqEvents</h3>${opts.mount ? '' : '<button class="tm-x" data-x>×</button>'}</div><div class="tm-main"><div class="tm-ed"><div class="tm-msg">Loading templates…</div></div><div class="tm-pv"></div></div><div class="tm-foot"></div></div>`;
    (opts.mount || document.body).appendChild(wrap);
    const close = () => { if (!opts.mount) wrap.remove(); };
    wrap.querySelector('[data-x]') && (wrap.querySelector('[data-x]').onclick = close);
    if (!opts.mount) wrap.addEventListener('click', e => { if (e.target === wrap) close(); });

    let T;
    try { T = await templates(); } catch (e) { wrap.querySelector('.tm-ed').innerHTML = `<div class="tm-msg err">${esc(e.message)}</div>`; return; }

    const state = {
      template: opts.template || 'custom',
      recipients: opts.recipients || [],
      fields: Object.assign({}, T.fields, opts.fields || {}),
      mode: 'now', when: '', device: 'desktop',
    };
    const tplOf = id => T.templates.find(t => t.id === id) || T.templates.find(t => t.id === 'custom');
    const start = tplOf(state.template);
    state.subject = opts.subject != null ? opts.subject : start.subject;
    state.body = opts.body != null ? opts.body : start.body;
    state.marketing = opts.marketing != null ? !!opts.marketing : !!start.marketing;
    state.style = opts.style || start.style || 'branded';

    const groups = [...new Set(T.templates.map(t => t.group))];
    const ed = wrap.querySelector('.tm-ed'), pv = wrap.querySelector('.tm-pv'), foot = wrap.querySelector('.tm-foot');
    const editable = opts.editableRecipients !== false && !(opts.recipients && opts.recipients.length === 1 && opts.lockRecipients);
    const usesEvent = () => /\{\{\s*(event_|deadline)/.test(state.subject + state.body);

    ed.innerHTML = `
      <div><label>Template</label><select data-k="template">${groups.map(g => `<optgroup label="${esc(g)}">${T.templates.filter(t => t.group === g).map(t => `<option value="${t.id}" ${t.id === state.template ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`).join('')}</select></div>
      <div><label>To <span data-count></span></label>
        ${editable ? `<div class="tm-row" style="grid-template-columns:1fr 1.3fr auto;margin-bottom:8px"><input data-nn placeholder="Name (optional)"><input data-ne type="email" placeholder="Email"><button type="button" class="tm-btn tm-ghost" data-addp style="padding:8px 14px">Add</button></div>
        <textarea data-k="to" rows="3" placeholder="Or paste a list: one per line, like  Jordan Ellis <jordan@shop.com>">${esc(state.recipients.map(r => r.name ? `${r.name} <${r.email}>` : r.email).join('\n'))}</textarea>
        <p class="tm-hint">Add a name and the email greets them by first name ("Hello Jordan,"). No name and it just says "Hello,". Each person gets their own email.</p>`
        : `<div>${state.recipients.map(r => `<span class="tm-chip">${esc(r.name || r.email)} · ${esc(r.email)}</span>`).join(' ')}</div>`}
      </div>
      <div><label>Subject</label><input data-k="subject" value="${esc(state.subject)}"></div>
      <div data-event style="display:none"><label>Show</label>
        <select data-show style="margin-bottom:8px">
          <option value="">Type the details in yourself</option>
          ${(T.shows || []).map(s => `<option value="${esc(s.id)}">${esc(s.name)}${s.event_date ? ' · ' + esc(fmtDate(s.event_date)) : ''}</option>`).join('')}
          <option value="tba">Not announced yet (date and venue TBA)</option>
        </select>
        <div class="tm-row" style="margin-bottom:8px"><input data-f="event_name" placeholder="Event name" value="${esc(state.fields.event_name)}"><input data-f="event_date" placeholder="Date" value="${esc(state.fields.event_date)}"></div>
        <div class="tm-row"><input data-f="event_time" placeholder="Time" value="${esc(state.fields.event_time)}"><input data-f="event_venue" placeholder="Venue" value="${esc(state.fields.event_venue)}"></div>
        <div style="margin-top:8px"><input data-f="deadline" placeholder="Deadline" value="${esc(state.fields.deadline)}"></div>
      </div>
      <div><div style="display:flex;align-items:center;gap:10px;margin-bottom:8px"><label style="margin:0;flex:1">Message</label><div class="tm-sw"><button type="button" data-edmode="design" class="on">Design</button><button type="button" data-edmode="text">Text</button></div></div>
        <div data-builder></div>
        <div data-textmode hidden><textarea class="tm-body" data-k="body">${esc(state.body)}</textarea>
        <p class="tm-hint"><code>**bold**</code> &nbsp;<code># Big headline</code> &nbsp;<code>## Label</code> &nbsp;<code>- list</code> &nbsp;<code>[Button](https://…)</code> &nbsp;<code>{{first_name}}</code> fills in each person's name.</p>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button type="button" class="tm-btn tm-ghost" data-img style="padding:7px 12px;font-size:12px">Add image</button><button type="button" class="tm-btn tm-ghost" data-btnins style="padding:7px 12px;font-size:12px">Add button</button></div></div>
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden data-imgf></div>
      <div><label style="display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-size:13px;color:#f3efe9"><input type="checkbox" data-k="marketing" style="width:auto" ${state.marketing ? 'checked' : ''}> Promotional email (adds an unsubscribe link, skips people who unsubscribed)</label></div>`;

    pv.innerHTML = `<div class="tm-pvh"><span>Preview</span><b data-psubj></b><span class="sp"></span><div class="tm-dev"><button data-theme="light" class="on">Light</button><button data-theme="dark">Dark</button></div><div class="tm-dev"><button data-dev="desktop" class="on">Desktop</button><button data-dev="mobile">Phone</button></div></div><div class="tm-frame"><iframe title="Email preview" sandbox="allow-popups"></iframe></div>`;
    foot.innerHTML = `<div class="tm-sw"><button data-mode="now" class="on">Send now</button><button data-mode="later">Schedule</button></div>
      <span class="tm-sched" data-sched style="display:none"><input type="datetime-local" class="tm-when" data-k="when"><select class="tm-tz" data-tz>${ZONES.map(([z, n]) => `<option value="${z}">${n}</option>`).join('')}${IN_US && !ZONES.some(z => z[0] === MY_TZ) ? `<option value="${MY_TZ}">My time (${cityOf(MY_TZ)})</option>` : ''}${!IN_US ? `<option value="${MY_TZ}">My time (${cityOf(MY_TZ)})</option>` : ''}</select><span class="tm-tzinfo" data-tzinfo></span></span>
      <span class="tm-msg" data-msg></span><span class="sp"></span>
      <button class="tm-btn tm-ghost" data-test>Send me a test</button>
      <button class="tm-btn tm-go" data-send>Send</button>`;

    const $ = s => wrap.querySelector(s);
    const iframe = $('iframe');
    const msg = (t, cls) => { const m = $('[data-msg]'); m.textContent = t || ''; m.className = 'tm-msg ' + (cls || ''); };
    const recips = () => editable ? parseRecipients($('[data-k="to"]').value) : state.recipients;

    // Default zone: your own if you're in the US, Atlanta (Eastern) if you're travelling.
    (() => { const sel = $('[data-tz]'); const saved = localStorage.getItem('tm-tz'); sel.value = IN_US ? (ZONES.some(z => z[0] === MY_TZ) || [...sel.options].some(o => o.value === MY_TZ) ? MY_TZ : 'America/New_York') : 'America/New_York'; if (saved && IN_US && [...sel.options].some(o => o.value === saved)) sel.value = saved; })();
    function showTz() {
      const sel = $('[data-tz]'), w = $('[data-k="when"]'), info = $('[data-tzinfo]');
      const d = w.value ? wallToDate(w.value, sel.value) : null;
      if (!d || isNaN(d)) { info.textContent = IN_US ? '' : `You're outside the US, so times are in ${sel.selectedOptions[0].textContent.replace(/ \(.*/, '')} time.`; return; }
      const parts = [`Arrives ${fmtIn(d, 'America/New_York')} ${tzShort('America/New_York', d)}`];
      if (sel.value !== 'America/New_York' && US_TZ.test(sel.value)) parts.push(`${fmtIn(d, sel.value)} ${tzShort(sel.value, d)}`);
      if (sel.value !== MY_TZ) parts.push(`${fmtIn(d, MY_TZ)} your time (${cityOf(MY_TZ)})`);
      info.innerHTML = (IN_US ? '' : '<b class="tm-away">Travel mode</b> ') + parts.join(' · ');
    }
    foot.addEventListener('input', e => { if (e.target.matches('[data-k="when"]')) showTz(); });
    foot.addEventListener('change', e => {
      if (!e.target.matches('[data-tz]')) return;
      const w = $('[data-k="when"]'), prev = e.target.dataset.prev || 'America/New_York';
      // Keep the same moment when switching zones; just re-show it in the new zone.
      if (w.value) { const d = wallToDate(w.value, prev); if (d) w.value = dateToWall(d, e.target.value); }
      e.target.dataset.prev = e.target.value; if (IN_US) localStorage.setItem('tm-tz', e.target.value); showTz();
    });
    $('[data-tz]').dataset.prev = $('[data-tz]').value;

    function refreshMeta() {
      const n = recips().length;
      $('[data-count]').innerHTML = n ? `<span class="tm-tag">${n} ${n === 1 ? 'person' : 'people'}</span>` : '';
      $('[data-event]').style.display = usesEvent() ? '' : 'none';
      $('[data-send]').textContent = state.mode === 'later' ? `Schedule${n ? ` (${n})` : ''}` : `Send${n ? ` to ${n}` : ''}`;
    }

    let timer = null, seq = 0;
    function preview() {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const my = ++seq;
        const sample = recips()[0] || { name: 'Alex Morgan', email: 'alex@example.com' };
        try {
          const r = await api('/preview', { subject: state.subject, body: state.body, marketing: state.marketing, fields: state.fields, sample, style: state.style });
          if (my !== seq) return;
          $('[data-psubj]').textContent = r.subject;
          state.lastHtml = r.html; paintFrame();
        } catch (e) { msg(e.message, 'err'); }
      }, 250);
    }

    ed.addEventListener('input', e => {
      const k = e.target.dataset.k, f = e.target.dataset.f;
      if (f) state.fields[f] = e.target.value;
      if (k === 'subject' || k === 'body') state[k] = e.target.value;
      if (k === 'marketing') state.marketing = e.target.checked;
      refreshMeta(); preview();
    });
    function applyShow(v) {
      const set = (k, val) => { state.fields[k] = val; const i = ed.querySelector(`[data-f="${k}"]`); if (i) i.value = val; };
      if (v === 'tba') {
        set('event_name', 'our next TorqEvents show'); set('event_date', 'To be announced'); set('event_time', 'To be announced'); set('event_venue', 'To be announced'); delete state.fields.event_id;
      } else if (v) {
        const s = (T.shows || []).find(x => String(x.id) === String(v)); if (!s) return;
        set('event_name', s.name); if (s.event_date) set('event_date', fmtDate(s.event_date)); set('event_venue', s.location || T.fields.event_venue); set('event_time', s.time || T.fields.event_time);
        state.fields.event_id = s.id;
      }
      preview();
    }
    /* ---------- Design mode: visual blocks ---------- */
    const BLOCKS = {
      image: ['▣', 'Photo'], headline: ['H', 'Big headline'], label: ['—', 'Small red label'], text: ['¶', 'Text'],
      products: ['▦', 'Products'], button: ['⬭', 'Button'], event: ['◷', 'Show details'], divider: ['―', 'Divider'], pass: ['⌗', 'Check-in QR pass'],
    };
    const pipe = l => l.split('|').slice(1).map(x => x.trim());
    function parseBlocks(body) {
      const out = []; let text = [];
      const flush = () => { while (text.length && !text[text.length - 1].trim()) text.pop(); while (text.length && !text[0].trim()) text.shift(); if (text.length) out.push({ t: 'text', text: text.join('\n') }); text = []; };
      for (const raw of String(body).replace(/\r/g, '').split('\n')) {
        const l = raw.trim(); let m;
        if (l.startsWith('::product')) { flush(); const [img, name, price, link] = pipe(l); const last = out[out.length - 1]; const it = { img: img || '', name: name || '', price: price || '', link: link || '' }; if (last && last.t === 'products' && !last.closed) last.items.push(it); else out.push({ t: 'products', items: [it] }); continue; }
        if (out.length && out[out.length - 1].t === 'products' && l) out[out.length - 1].closed = true;
        if (l.startsWith('::image')) { flush(); const [src, link, caption] = pipe(l); out.push({ t: 'image', src: src || '', link: link || '', caption: caption || '' }); continue; }
        if ((m = l.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/)) && !/qr/i.test(m[1])) { flush(); out.push({ t: 'image', src: m[2], link: '', caption: '' }); continue; }
        if (l.startsWith('::event')) { flush(); out.push({ t: 'event' }); continue; }
        if (/^\{\{\s*pass_block\s*\}\}$/.test(l)) { flush(); out.push({ t: 'pass' }); continue; }
        if (l === '---') { flush(); out.push({ t: 'divider' }); continue; }
        if ((m = l.match(/^#\s+(.*)/))) { flush(); out.push({ t: 'headline', text: m[1] }); continue; }
        if ((m = l.match(/^##\s+(.*)/))) { flush(); out.push({ t: 'label', text: m[1] }); continue; }
        if ((m = l.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/))) { flush(); out.push({ t: 'button', label: m[1], link: m[2] }); continue; }
        text.push(raw);
      }
      flush();
      return out;
    }
    const clean = v => String(v || '').replace(/\|/g, '/').trim();
    function serialize(blocks) {
      return blocks.map(b => ({
        image: () => b.src ? `::image | ${clean(b.src)} | ${clean(b.link)} | ${clean(b.caption)}`.replace(/(\s\|\s)+$/, '') : '',
        headline: () => b.text ? `# ${b.text.trim()}` : '',
        label: () => b.text ? `## ${b.text.trim()}` : '',
        text: () => (b.text || '').trim(),
        products: () => b.items.filter(i => i.img || i.name).map(i => `::product | ${clean(i.img)} | ${clean(i.name)} | ${clean(i.price)} | ${clean(i.link)}`).join('\n'),
        button: () => b.label && b.link ? `[${b.label.replace(/[\[\]]/g, '')}](${/^https?:/.test(b.link) ? b.link.trim() : 'https://' + b.link.trim()})` : '',
        event: () => '::event | {{event_name}} | {{event_date}} | {{event_time}} | {{event_venue}}',
        divider: () => '---',
        pass: () => '{{pass_block}}',
      })[b.t]()).filter(Boolean).join('\n\n');
    }
    let blocks = parseBlocks(state.body), edMode = 'design';
    const builder = ed.querySelector('[data-builder]');
    const pic = u => String(u || '').replace(/\{\{\s*asset_base\s*\}\}/g, location.origin);
    const inp = (k, v, ph, extra = '') => `<input data-bf="${k}" value="${esc(v || '')}" placeholder="${esc(ph)}" ${extra}>`;
    function blockBody(b, i) {
      switch (b.t) {
        case 'image': return `<div class="tb-img">${b.src ? `<img src="${esc(pic(b.src))}" alt="">` : ''}<button type="button" class="tb-up" data-upload="${i}">${b.src ? 'Replace photo' : 'Upload photo'}</button></div>${inp('link', b.link, 'Link when tapped (optional)')}${inp('caption', b.caption, 'Caption (optional)')}`;
        case 'headline': return inp('text', b.text, 'Built for the culture.');
        case 'label': return inp('text', b.text, 'New Drop');
        case 'text': return `<textarea data-bf="text" rows="${Math.min(10, Math.max(3, (b.text || '').split('\n').length + 1))}" placeholder="Write here. **bold** and - lists work.">${esc(b.text || '')}</textarea>`;
        case 'products': return `<div class="tb-prod">${b.items.map((it, j) => `<div class="tb-pi">${it.img ? `<img src="${esc(pic(it.img))}" alt="" data-upload="${i}:${j}" title="Replace photo">` : `<button type="button" class="tb-up" data-upload="${i}:${j}" style="aspect-ratio:1">Upload photo</button>`}<button type="button" class="x" data-delitem="${i}:${j}" title="Remove">×</button><input data-pf="${j}:name" value="${esc(it.name)}" placeholder="Product name"><input data-pf="${j}:price" value="${esc(it.price)}" placeholder="Price"><input data-pf="${j}:link" value="${esc(it.link)}" placeholder="Product link"></div>`).join('')}</div><button type="button" class="tb-up" data-additem="${i}">+ Add product</button>`;
        case 'button': return `<div class="tm-row">${inp('label', b.label, 'Shop Now')}${inp('link', b.link, 'https://torqevents.com/…')}</div>`;
        case 'event': return `<div class="tb-note">Shows the name, date, time and venue of the show picked above.</div>`;
        case 'divider': return `<div class="tb-note">A thin line to separate sections.</div>`;
        case 'pass': return `<div class="tb-note">Each person's own check-in QR code, pass code and parking spot.</div>`;
      }
    }
    function drawBlocks() {
      builder.innerHTML = blocks.map((b, i) => `<div class="tb" data-bi="${i}"><div class="tb-h"><i>${BLOCKS[b.t][0]}</i>${BLOCKS[b.t][1]}<span class="sp"></span><button type="button" data-mv="${i}:-1" title="Move up">↑</button><button type="button" data-mv="${i}:1" title="Move down">↓</button><button type="button" data-del="${i}" title="Remove">✕</button></div><div class="tb-b">${blockBody(b, i)}</div></div>`).join('') +
        `<div class="tb-add"><span>Add a section</span>${Object.entries(BLOCKS).map(([k, [ic, n]]) => `<button type="button" data-addb="${k}">${ic}&nbsp; ${n}</button>`).join('')}</div>`;
    }
    function syncFromBlocks() { state.body = serialize(blocks); $('[data-k="body"]').value = state.body; refreshMeta(); preview(); }
    let uploadTarget = null;
    builder.addEventListener('input', e => {
      const card = e.target.closest('[data-bi]'); if (!card) return; const b = blocks[+card.dataset.bi];
      if (e.target.dataset.bf) b[e.target.dataset.bf] = e.target.value;
      if (e.target.dataset.pf) { const [j, k] = e.target.dataset.pf.split(':'); b.items[+j][k] = e.target.value; }
      syncFromBlocks();
    });
    builder.addEventListener('click', e => {
      const t = e.target.closest('button,img'); if (!t) return;
      const d = t.dataset;
      if (d.addb) { const nb = { t: d.addb }; if (d.addb === 'products') nb.items = [{ img: '', name: '', price: '', link: '' }, { img: '', name: '', price: '', link: '' }]; if (d.addb === 'button') { nb.label = 'Shop Now'; nb.link = 'https://torqevents.com/pages/merchandise'; } blocks.push(nb); drawBlocks(); syncFromBlocks(); builder.querySelector(`[data-bi="${blocks.length - 1}"]`).scrollIntoView({ block: 'nearest' }); return; }
      if (d.del !== undefined) { blocks.splice(+d.del, 1); drawBlocks(); return syncFromBlocks(); }
      if (d.mv) { const [i, dir] = d.mv.split(':').map(Number), j = i + dir; if (j < 0 || j >= blocks.length) return; [blocks[i], blocks[j]] = [blocks[j], blocks[i]]; drawBlocks(); return syncFromBlocks(); }
      if (d.additem) { blocks[+d.additem].items.push({ img: '', name: '', price: '', link: '' }); drawBlocks(); return syncFromBlocks(); }
      if (d.delitem) { const [i, j] = d.delitem.split(':').map(Number); blocks[i].items.splice(j, 1); if (!blocks[i].items.length) blocks.splice(i, 1); drawBlocks(); return syncFromBlocks(); }
      if (d.upload !== undefined) { uploadTarget = d.upload; $('[data-imgf]').click(); }
    });
    async function uploadFile(f) {
      const blob = await shrink(f);
      const r = await fetch('/api/email/image', { method: 'POST', headers: { 'content-type': blob.type, 'x-file-name': f.name.slice(0, 80), authorization: 'Bearer ' + (token() || '') }, body: blob });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Upload failed.');
      return j.url;
    }
    function setEdMode(m) {
      if (m === edMode) return;
      if (m === 'design') { blocks = parseBlocks($('[data-k="body"]').value); drawBlocks(); }
      edMode = m;
      builder.hidden = m !== 'design'; ed.querySelector('[data-textmode]').hidden = m !== 'text';
      ed.querySelectorAll('[data-edmode]').forEach(b => b.classList.toggle('on', b.dataset.edmode === m));
    }
    ed.querySelectorAll('[data-edmode]').forEach(b => b.onclick = () => setEdMode(b.dataset.edmode));
    drawBlocks();
    function paintStyle() {}
    function addPerson() {
      const n = $('[data-nn]'), em = $('[data-ne]'); if (!n || !em) return;
      const email = em.value.trim(), name = n.value.trim().replace(/[<>]/g, '');
      if (!/^\S+@\S+\.[a-z]{2,}$/i.test(email)) { msg('Enter a valid email address.', 'err'); return em.focus(); }
      const ta = $('[data-k="to"]');
      ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + (name ? `${name} <${email}>` : email);
      n.value = ''; em.value = ''; n.focus(); msg('');
      refreshMeta(); preview();
    }
    ed.addEventListener('click', e => { if (e.target.matches('[data-addp]')) addPerson(); });
    ed.addEventListener('keydown', e => { if ((e.target.matches('[data-ne]') || e.target.matches('[data-nn]')) && e.key === 'Enter') { e.preventDefault(); addPerson(); } });
    function insertAtCursor(text) {
      const ta = $('[data-k="body"]'), st = ta.selectionStart ?? ta.value.length;
      ta.value = ta.value.slice(0, st) + text + ta.value.slice(ta.selectionEnd ?? st);
      ta.focus(); ta.selectionStart = ta.selectionEnd = st + text.length;
      state.body = ta.value; refreshMeta(); preview();
    }
    async function shrink(file) {
      // Resize big photos to 1200px wide so emails load fast (GIFs are kept as they are).
      if (file.type === 'image/gif') return file;
      const img = await createImageBitmap(file); const w = Math.min(1200, img.width), h = Math.round(img.height * w / img.width);
      const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
    }
    ed.addEventListener('click', async e => {
      if (e.target.matches('[data-img]')) return $('[data-imgf]').click();
      if (e.target.matches('[data-btnins]')) {
        const label = prompt('Button text', 'Shop Now'); if (!label) return;
        const url = prompt('Where should it go? (full link)', 'https://torqevents.com'); if (!url) return;
        return insertAtCursor(`\n[${label}](${/^https?:/.test(url) ? url : 'https://' + url})\n`);
      }
    });
    ed.addEventListener('change', async e => {
      if (!e.target.matches('[data-imgf]')) return;
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      msg('Uploading image…');
      if (uploadTarget !== null) {
        const tgt = String(uploadTarget); uploadTarget = null;
        try {
          const url = await uploadFile(f);
          if (tgt.includes(':')) { const [i, j] = tgt.split(':').map(Number); blocks[i].items[j].img = url; if (!blocks[i].items[j].name) blocks[i].items[j].name = f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' '); }
          else blocks[+tgt].src = url;
          drawBlocks(); syncFromBlocks(); msg('Photo added', 'ok');
        } catch (x) { msg(x.message, 'err'); }
        return;
      }
      try {
        const blob = await shrink(f);
        const r = await fetch('/api/email/image', { method: 'POST', headers: { 'content-type': blob.type, 'x-file-name': f.name.slice(0, 80), authorization: 'Bearer ' + (token() || '') }, body: blob });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Upload failed.');
        insertAtCursor(`\n![${f.name.replace(/\.[a-z]+$/i, '').replace(/[\[\]]/g, '') || 'Image'}](${j.url})\n`);
        msg('Image added', 'ok');
      } catch (x) { msg(x.message, 'err'); }
    });
    ed.addEventListener('change', e => {
      if (e.target.matches('[data-show]')) return applyShow(e.target.value);
      if (e.target.dataset.k === 'marketing') { state.marketing = e.target.checked; preview(); }
      if (e.target.dataset.k !== 'template') return;
      const t = tplOf(e.target.value);
      const dirty = state.body !== tplOf(state.template).body || state.subject !== tplOf(state.template).subject;
      if (dirty && !confirm('Switch template? Your edits to this message will be replaced.')) { e.target.value = state.template; return; }
      state.template = t.id; state.subject = t.subject; state.body = t.body; state.marketing = !!t.marketing; state.style = t.style || 'branded'; paintStyle(); blocks = parseBlocks(t.body); drawBlocks();
      $('[data-k="subject"]').value = t.subject; $('[data-k="body"]').value = t.body; $('[data-k="marketing"]').checked = state.marketing;
      refreshMeta(); preview();
    });
    function paintFrame() { if (!state.lastHtml) return; iframe.srcdoc = state.theme === 'dark' ? state.lastHtml.replace('@media (prefers-color-scheme: dark){', '@media all{') : state.lastHtml; }
    pv.addEventListener('click', e => {
      const th = e.target.dataset.theme;
      if (th) { state.theme = th; pv.querySelectorAll('[data-theme]').forEach(b => b.classList.toggle('on', b.dataset.theme === th)); return paintFrame(); }
      const d = e.target.dataset.dev; if (!d) return;
      pv.querySelectorAll('[data-dev]').forEach(b => b.classList.toggle('on', b.dataset.dev === d));
      $('.tm-frame').classList.toggle('mobile', d === 'mobile');
    });
    foot.addEventListener('click', async e => {
      const mode = e.target.dataset.mode;
      if (mode) {
        state.mode = mode;
        foot.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
        const w = $('[data-k="when"]'); $('[data-sched]').style.display = mode === 'later' ? '' : 'none';
        if (mode === 'later' && !w.value) { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); w.value = dateToWall(d, $('[data-tz]').value); }
        showTz();
        refreshMeta(); return;
      }
      if (e.target.matches('[data-test]')) return sendTest();
      if (e.target.matches('[data-send]')) return send();
    });

    async function sendTest() {
      const me = prompt('Send a test copy to which email?', localStorage.getItem('tm-test-to') || '');
      if (!me) return;
      localStorage.setItem('tm-test-to', me);
      msg('Sending test…');
      try {
        const sample = recips()[0] || {};
        await api('/send', { recipients: [{ ...sample, email: me }], subject: '[TEST] ' + state.subject, body: state.body, marketing: state.marketing, fields: state.fields, template: 'test', allow_repeat: true, style: state.style });
        msg('Test sent to ' + me, 'ok');
      } catch (e) { msg(e.message, 'err'); }
    }

    async function send() {
      const list = recips();
      if (!list.length) return msg('Add at least one email address.', 'err');
      if (!state.subject.trim()) return msg('Add a subject.', 'err');
      let when = null;
      if (state.mode === 'later') {
        const v = $('[data-k="when"]').value;
        if (!v) return msg('Pick a date and time.', 'err');
        const d = wallToDate(v, $('[data-tz]').value);
        if (!d || isNaN(d)) return msg('Pick a valid date and time.', 'err');
        if (d.getTime() < Date.now() - 60e3) return msg('That time has already passed.', 'err');
        when = d.toISOString();
      }
      const base = { style: state.style, subject: state.subject, body: state.body, marketing: state.marketing, fields: state.fields, template: state.template, record_ref: opts.record_ref, allow_repeat: !!opts.record_ref };
      let check;
      try { check = await api('/send', { ...base, recipients: list, dry_run: true, scheduled_at: undefined }); } catch (e) { return msg(e.message, 'err'); }
      const sk = check.skipped || {};
      const notes = [sk.unsubscribed && sk.unsubscribed.length ? `${sk.unsubscribed.length} unsubscribed` : '', sk.already_sent && sk.already_sent.length ? `${sk.already_sent.length} already got this email` : '', sk.bounced_before && sk.bounced_before.length ? `${sk.bounced_before.length} bounced before` : '', sk.bad_address && sk.bad_address.length ? `${sk.bad_address.length} bad address (${sk.bad_address.map(b => b.email).join(', ')})` : '', sk.invalid && sk.invalid.length ? `${sk.invalid.length} invalid` : ''].filter(Boolean).join(', ');
      if (!check.will_send) return msg('Nobody left to send to' + (notes ? ` (${notes}).` : '.'), 'err');
      const whenTxt = when ? ` on ${new Date(when).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ' now';
      if (!confirm(`Send "${state.subject}" to ${check.will_send} ${check.will_send === 1 ? 'person' : 'people'}${whenTxt}?${notes ? `\n\nSkipping: ${notes}.` : ''}`)) return;

      const btn = $('[data-send]'); btn.disabled = true;
      if (opts.beforeSend) {
        try { const extra = await opts.beforeSend({ subject: state.subject, count: check.will_send, scheduled_at: when }); if (extra) Object.assign(base, extra, { allow_repeat: true }); }
        catch (e) { btn.disabled = false; return msg(e.message, 'err'); }
      }
      const size = /\{\{\s*pass_block\s*\}\}/.test(state.body) ? 20 : 50;
      let sent = 0, failed = [];
      try {
        for (let i = 0; i < list.length; i += size) {
          msg(`${when ? 'Scheduling' : 'Sending'}… ${Math.min(i + size, list.length)}/${list.length}`);
          const r = await api('/send', { ...base, recipients: list.slice(i, i + size), scheduled_at: when || undefined });
          sent += r.sent || 0; failed = failed.concat(r.failed || []);
        }
        msg(`${when ? 'Scheduled' : 'Sent'} ${sent}${failed.length ? ` · ${failed.length} failed` : ''}`, failed.length ? 'err' : 'ok');
        opts.onSent && opts.onSent({ sent, failed, scheduled_at: when });
        if (!opts.mount && !failed.length) setTimeout(close, 1400);
      } catch (e) { msg(e.message, 'err'); }
      btn.disabled = false;
    }

    // Start on the show this email is about, or else the next upcoming show.
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = (T.shows || []).filter(s => s.event_date && s.event_date >= today).sort((a, b) => a.event_date.localeCompare(b.event_date))[0];
    const startShow = (opts.fields && opts.fields.event_id && (T.shows || []).find(s => String(s.id) === String(opts.fields.event_id))) || (!(opts.fields && opts.fields.event_name) && upcoming);
    if (startShow) { ed.querySelector('[data-show]').value = String(startShow.id); applyShow(String(startShow.id)); }

    refreshMeta(); preview();
    return { close };
  }

  function notify(kind, ref) {
    try {
      fetch(API + '/notify', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ kind }, ref || {})) }).catch(() => {});
    } catch (e) {}
  }


  /* Approve / decline: the email is shown first; nothing goes out until someone presses Send.
     Sponsors are never emailed about a decision. */
  function flash(text, kind, action) {
    let el = document.getElementById('tm-flash');
    if (!el) { el = document.createElement('div'); el.id = 'tm-flash'; document.body.appendChild(el); }
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99999;max-width:92vw;padding:12px 16px;border-radius:10px;font:500 14px/1.4 system-ui,sans-serif;display:flex;gap:12px;align-items:center;box-shadow:0 10px 30px rgba(0,0,0,.4);color:#fff;background:' + (kind === 'err' ? '#7a1414' : '#141416') + ';border:1px solid ' + (kind === 'err' ? '#e0261f' : '#2d2d33');
    el.textContent = text;
    if (action) { const b = document.createElement('button'); b.textContent = action.label; b.style.cssText = 'background:#e0261f;color:#fff;border:0;border-radius:6px;padding:6px 10px;font:600 13px system-ui;cursor:pointer'; b.onclick = () => { el.remove(); action.run(); }; el.appendChild(b); }
    clearTimeout(el._t); el._t = setTimeout(() => el && el.remove(), action ? 12000 : 5000);
  }
  const DP_CSS = `.dp-bg{position:fixed;inset:0;z-index:99998;background:rgba(5,4,4,.78);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Manrope,Inter,system-ui,sans-serif}
.dp{width:min(720px,100%);max-height:100%;background:#0f0d0c;border:1px solid #2a2622;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;color:#f3efe9;box-shadow:0 30px 80px rgba(0,0,0,.6)}
.dp-h{padding:14px 18px;border-bottom:1px solid #2a2622;background:#141210}.dp-h h3{margin:0 0 4px;font:700 16px Sora,Manrope,sans-serif}.dp-h p{margin:0;font:13px/1.5 Manrope,sans-serif;color:#a39d95}.dp-h b{color:#f3efe9}
.dp-warn{margin-top:8px;color:#ffb547!important;font-weight:700}
.dp-f{flex:1;min-height:300px;background:#0a0908;padding:12px;overflow:auto}.dp-f iframe{width:100%;height:58vh;border:0;border-radius:8px;background:#f3f1ee}
.dp-b{display:flex;gap:8px;flex-wrap:wrap;padding:12px 18px;border-top:1px solid #2a2622;background:#141210}.dp-b .sp{flex:1}
.dp-b button{border:0;border-radius:8px;padding:11px 16px;font:700 14px Manrope,system-ui,sans-serif;cursor:pointer}
.dp-send{background:#e2222c;color:#fff}.dp-send:disabled{opacity:.5}.dp-alt{background:#1b1816;color:#f3efe9;border:1px solid #2a2622!important}`;
  function previewBox(r, fallback) {
    return new Promise(done => {
      if (!document.getElementById('dp-css')) { const st = document.createElement('style'); st.id = 'dp-css'; st.textContent = DP_CSS; document.head.appendChild(st); }
      const bg = document.createElement('div'); bg.className = 'dp-bg';
      bg.innerHTML = `<div class="dp" role="dialog" aria-label="Email preview"><div class="dp-h"><h3>Preview the email before it goes out</h3><p>To <b>${esc(r.to)}</b><br>Subject: <b>${esc(r.subject)}</b></p>${r.already ? '<p class="dp-warn">This person was already emailed about this decision. Sending again sends a second copy.</p>' : ''}</div><div class="dp-f"><iframe title="Email preview" sandbox=""></iframe></div><div class="dp-b"><button class="dp-alt" data-a="skip">Don't send</button>${fallback ? '<button class="dp-alt" data-a="edit">Edit before sending</button>' : ''}<span class="sp"></span><button class="dp-send" data-a="send">Send email</button></div></div>`;
      bg.querySelector('iframe').srcdoc = r.html || '';
      const close = v => { bg.remove(); done(v); };
      bg.addEventListener('click', e => { const a = e.target.closest('[data-a]'); if (a) close(a.dataset.a); else if (e.target === bg) close('skip'); });
      document.body.appendChild(bg);
    });
  }
  async function decide(kind, id, status, fallback) {
    if (kind === 'sponsor') return { ok: true, skipped: 'sponsors are not emailed' };
    try {
      const pv = await api('/decision', { kind, id, status, preview: true });
      if (pv.skipped === 'no email for this status' || !pv.preview) return pv;
      const choice = await previewBox(pv, fallback);
      if (choice === 'skip') { flash('No email sent.', 'ok'); return { ok: true, skipped: 'not sent' }; }
      if (choice === 'edit') { fallback(); return { ok: true, skipped: 'edited' }; }
      const r = await api('/decision', { kind, id, status, resend: pv.already });
      if (r.skipped === 'already emailed') { flash('Already emailed ' + r.to + ' about this.', 'ok'); return r; }
      if (!r.ok) { flash(r.error || 'The email did not send.', 'err', fallback ? { label: 'Write it myself', run: fallback } : null); return r; }
      flash((r.queued ? 'Email queued for tomorrow morning: ' : 'Email sent to ') + r.to, 'ok');
      return r;
    } catch (e) {
      flash(e.message + ' The email was not sent.', 'err', fallback ? { label: 'Write it myself', run: fallback } : null);
      return { ok: false };
    }
  }

  // Careers: offer two interview times. Resolves 'sent', 'hire' (skip the interview, send the welcome email) or 'cancel'.
  // app = { id, full_name, email, job_title }. Times are entered and shown in Eastern Time.
  const IV_CSS = `.iv-b{padding:16px 18px;display:grid;gap:12px;overflow:auto}.iv-b label{display:grid;gap:6px;font:700 11px Manrope,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#a39d95}
.iv-b input,.iv-b select{background:#1b1816;border:1px solid #2a2622;border-radius:9px;color:#f3efe9;padding:11px 12px;font:15px Manrope,system-ui,sans-serif;color-scheme:dark;width:100%}
.iv-b input:focus,.iv-b select:focus{outline:none;border-color:#e2222c}.iv-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:560px){.iv-row{grid-template-columns:1fr}}
.iv-note{font:13px/1.5 Manrope,sans-serif;color:#a39d95;margin:0}.iv-st{font:600 13px/1.5 Manrope,sans-serif;background:#1b1816;border:1px solid #2a2622;border-radius:9px;padding:10px 12px;color:#f3efe9}.iv-st b{color:#4ade80}.iv-err{color:#ff6b72;font:600 13px Manrope,sans-serif;min-height:1em;margin:0}`;
  async function interview(app, opts = {}) {
    if (!document.getElementById('dp-css')) { const st = document.createElement('style'); st.id = 'dp-css'; st.textContent = DP_CSS; document.head.appendChild(st); }
    if (!document.getElementById('iv-css')) { const st = document.createElement('style'); st.id = 'iv-css'; st.textContent = IV_CSS; document.head.appendChild(st); }
    let prior = null; try { prior = (await api('/interview?app_id=' + encodeURIComponent(app.id))).invite; } catch (e) {}
    const pad = n => String(n).padStart(2, '0');
    const etNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    const min = `${etNow.getFullYear()}-${pad(etNow.getMonth() + 1)}-${pad(etNow.getDate())}T${pad(etNow.getHours())}:${pad(etNow.getMinutes())}`;
    const stLine = !prior ? '' : prior.status === 'booked' ? `<div class="iv-st">Already booked: <b>${esc(prior.slots[prior.chosen].label)}</b>. Sending new times cancels that booking link.</div>`
      : prior.status === 'neither' ? `<div class="iv-st">${esc(app.full_name)} said neither of the last two times works. Pick two new ones.</div>`
      : `<div class="iv-st">Times already sent (${esc(prior.slots.map(s => s.label).join(' or '))}), waiting for them to pick. Sending new times replaces them.</div>`;
    return new Promise(done => {
      const bg = document.createElement('div'); bg.className = 'dp-bg';
      bg.innerHTML = `<div class="dp" role="dialog" aria-label="Schedule a virtual interview"><div class="dp-h"><h3>Schedule a virtual interview</h3><p>For <b>${esc(app.full_name)}</b> (${esc(app.email)})${app.job_title ? ' · ' + esc(app.job_title) : ''}<br>Pick two times. They choose one from the email and both of you get a confirmation.</p></div>
        <div class="iv-b">${stLine}<div class="iv-row"><label>Option 1<input type="datetime-local" id="iv1" min="${min}" step="900"></label><label>Option 2<input type="datetime-local" id="iv2" min="${min}" step="900"></label></div>
        <p class="iv-note">Times are Eastern Time.</p>
        <div class="iv-row"><label>Length<select id="ivm"><option value="15">15 minutes</option><option value="20">20 minutes</option><option value="30" selected>30 minutes</option><option value="45">45 minutes</option><option value="60">1 hour</option></select></label>
        <label>Video link (optional)<input id="ivl" type="url" inputmode="url" placeholder="https://meet.google.com/…" value="${esc(prior && prior.link || '')}"></label></div>
        <p class="iv-note">Google Meet, Zoom or Teams. They get it once they pick a time. Leave it empty to send it yourself later.</p><p class="iv-err" id="iver" role="alert"></p></div>
        <div class="dp-b"><button class="dp-alt" data-a="cancel">Cancel</button>${opts.allowHire ? '<button class="dp-alt" data-a="hire">Skip interview, hire now</button>' : ''}<span class="sp"></span><button class="dp-send" data-a="next">Preview email</button></div></div>`;
      const close = v => { bg.remove(); done(v); };
      const err = t => { bg.querySelector('#iver').textContent = t; };
      bg.addEventListener('click', async e => {
        const a = e.target.closest('[data-a]');
        if (!a) { if (e.target === bg) close('cancel'); return; }
        if (a.dataset.a !== 'next') return close(a.dataset.a);
        const body = { app_id: app.id, slots: [bg.querySelector('#iv1').value, bg.querySelector('#iv2').value], minutes: +bg.querySelector('#ivm').value, link: bg.querySelector('#ivl').value.trim() };
        if (!body.slots[0] || !body.slots[1]) return err('Pick both times.');
        if (body.slots[0] === body.slots[1]) return err('Pick two different times.');
        if (body.link && !/^https:\/\//i.test(body.link)) return err('The video link must start with https://');
        a.disabled = true; err('');
        try {
          const pv = await api('/interview', { ...body, preview: true });
          bg.style.display = 'none';
          const choice = await previewBox(pv, null);
          if (choice !== 'send') { bg.style.display = ''; a.disabled = false; return; }
          if (opts.beforeSend) await opts.beforeSend();
          const r = await api('/interview', body);
          if (!r.ok) { bg.style.display = ''; a.disabled = false; return err(r.error || 'The email did not send.'); }
          flash((r.queued ? 'Interview email queued: ' : 'Interview times sent to ') + r.to, 'ok');
          close('sent');
        } catch (x) { bg.style.display = ''; a.disabled = false; err(x.message); }
      });
      document.body.appendChild(bg);
      bg.querySelector('#iv1').focus();
    });
  }
  // The latest interview invite for an applicant (or null), for showing its status.
  async function interviewStatus(appId) { try { return (await api('/interview?app_id=' + encodeURIComponent(appId))).invite; } catch (e) { return null; } }

  window.TorqMail = { compose, notify, decide, parseRecipients, api, templates, interview, interviewStatus };
})();
