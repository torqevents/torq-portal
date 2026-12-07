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
        ${editable ? `<textarea data-k="to" rows="3" placeholder="Paste emails: one per line, or copied from a spreadsheet">${esc(state.recipients.map(r => r.name ? `${r.name} <${r.email}>` : r.email).join('\n'))}</textarea>
        <p class="tm-hint">Each person gets their own email. Nobody sees the other addresses.</p>`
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
      <div><label>Message</label><textarea class="tm-body" data-k="body">${esc(state.body)}</textarea>
        <p class="tm-hint"><code>**bold**</code> &nbsp;<code>## Heading</code> &nbsp;<code>- list</code> &nbsp;<code>[Button](https://…)</code> &nbsp;<code>![Photo](link)</code> &nbsp;<code>{{first_name}}</code> fills in each person's name.</p>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button type="button" class="tm-btn tm-ghost" data-img style="padding:7px 12px;font-size:12px">Add image</button><button type="button" class="tm-btn tm-ghost" data-btnins style="padding:7px 12px;font-size:12px">Add button</button><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden data-imgf></div></div>
      <div><label style="display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-size:13px;color:#f3efe9"><input type="checkbox" data-k="marketing" style="width:auto" ${state.marketing ? 'checked' : ''}> Promotional email (adds an unsubscribe link, skips people who unsubscribed)</label></div>`;

    pv.innerHTML = `<div class="tm-pvh"><span>Preview</span><b data-psubj></b><span class="sp"></span><div class="tm-dev"><button data-theme="light" class="on">Light</button><button data-theme="dark">Dark</button></div><div class="tm-dev"><button data-dev="desktop" class="on">Desktop</button><button data-dev="mobile">Phone</button></div></div><div class="tm-frame"><iframe title="Email preview" sandbox="allow-popups"></iframe></div>`;
    foot.innerHTML = `<div class="tm-sw"><button data-mode="now" class="on">Send now</button><button data-mode="later">Schedule</button></div>
      <input type="datetime-local" class="tm-when" data-k="when" style="display:none">
      <span class="tm-msg" data-msg></span><span class="sp"></span>
      <button class="tm-btn tm-ghost" data-test>Send me a test</button>
      <button class="tm-btn tm-go" data-send>Send</button>`;

    const $ = s => wrap.querySelector(s);
    const iframe = $('iframe');
    const msg = (t, cls) => { const m = $('[data-msg]'); m.textContent = t || ''; m.className = 'tm-msg ' + (cls || ''); };
    const recips = () => editable ? parseRecipients($('[data-k="to"]').value) : state.recipients;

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
    function paintStyle() {}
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
      state.template = t.id; state.subject = t.subject; state.body = t.body; state.marketing = !!t.marketing; state.style = t.style || 'branded'; paintStyle();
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
        const w = $('[data-k="when"]'); w.style.display = mode === 'later' ? '' : 'none';
        if (mode === 'later' && !w.value) { const d = new Date(Date.now() + 3600e3); d.setMinutes(0, 0, 0); w.value = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); }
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
        when = new Date(v).toISOString();
      }
      const base = { style: state.style, subject: state.subject, body: state.body, marketing: state.marketing, fields: state.fields, template: state.template, record_ref: opts.record_ref, allow_repeat: !!opts.record_ref };
      let check;
      try { check = await api('/send', { ...base, recipients: list, dry_run: true, scheduled_at: undefined }); } catch (e) { return msg(e.message, 'err'); }
      const sk = check.skipped || {};
      const notes = [sk.unsubscribed && sk.unsubscribed.length ? `${sk.unsubscribed.length} unsubscribed` : '', sk.already_sent && sk.already_sent.length ? `${sk.already_sent.length} already got this email` : '', sk.invalid && sk.invalid.length ? `${sk.invalid.length} invalid` : ''].filter(Boolean).join(', ');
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

  window.TorqMail = { compose, notify, parseRecipients, api, templates };
})();
