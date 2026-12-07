(function () {
  if (window.torqMfaGate) return;
  var ISSUER = 'TORQ Events';
  window.torqMfaGate = function (sb) {
    if (!sb || !sb.auth || !sb.auth.mfa || sb.__torqMfa) return;
    sb.__torqMfa = true;
    var el = null, busy = false, mode = '';
    var auth = sb.auth;
    var getSession0 = auth.getSession.bind(auth);
    var signIn0 = auth.signInWithPassword.bind(auth);
    var aalOf = function (s) {
      try { var p = s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(atob(p + '==='.slice((p.length + 3) % 4))).aal || null; } catch (e) { return null; }
    };
    var hold = function () { setTimeout(check, 0); return new Promise(function () {}); };
    // The page's own code must not run (team lookups, "not on the team" sign-outs) until the
    // 6-digit code is entered: hold it here; after a correct code the page reloads at aal2.
    auth.getSession = async function () {
      var r = await getSession0();
      var s = r && r.data && r.data.session;
      if (s && aalOf(s) !== 'aal2') return hold();
      return r;
    };
    auth.signInWithPassword = async function (c) {
      var r = await signIn0(c);
      var s = r && !r.error && r.data && r.data.session;
      if (s && aalOf(s) !== 'aal2') return hold();
      return r;
    };
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

    function mount(html) {
      if (!el) { el = document.createElement('div'); el.className = 'tmfa'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); }
      if (!el.isConnected) (document.body || document.documentElement).appendChild(el);
      el.innerHTML = '<div class="tmfa-card">' + html + '</div>';
      document.documentElement.style.overflow = 'hidden';
      var out = el.querySelector('[data-out]');
      if (out) out.onclick = async function () { out.disabled = true; try { await sb.auth.signOut(); } catch (e) {} location.reload(); };
      var c = el.querySelector('.tmfa-code'); if (c) setTimeout(function () { c.focus(); }, 50);
    }
    function close() { if (el) el.remove(); mode = ''; document.documentElement.style.overflow = ''; }
    function foot(email) { return '<div class="tmfa-foot">' + (email ? 'Signed in as ' + esc(email) + ' · ' : '') + '<button class="tmfa-link" data-out>Sign out</button></div>'; }
    function wire(factorId, onDone) {
      var f = el.querySelector('form'), inp = el.querySelector('.tmfa-code'), btn = el.querySelector('.tmfa-btn'), err = el.querySelector('.tmfa-err');
      inp.addEventListener('input', function () { inp.value = inp.value.replace(/\D/g, '').slice(0, 6); if (inp.value.length === 6) f.requestSubmit ? f.requestSubmit() : btn.click(); });
      f.onsubmit = async function (e) {
        e.preventDefault();
        if (btn.disabled) return;
        if (inp.value.length !== 6) { err.textContent = 'Enter the 6-digit code.'; err.classList.add('on'); return; }
        btn.disabled = true; btn.textContent = 'Checking…'; err.classList.remove('on');
        var r = await sb.auth.mfa.challengeAndVerify({ factorId: factorId, code: inp.value });
        if (r.error) {
          err.textContent = /invalid|expired|code/i.test(r.error.message) ? "That code didn't work. Wait for a new code and try again." : r.error.message;
          err.classList.add('on'); btn.disabled = false; btn.textContent = 'Verify'; inp.value = ''; inp.focus(); return;
        }
        btn.textContent = 'Verified ✓';
        if (onDone) onDone();
        setTimeout(function () { location.reload(); }, 400);
      };
    }

    async function showEnroll(email) {
      mode = 'enroll';
      mount('<div class="tmfa-spin"></div><p>Getting your QR code…</p>');
      var list = await sb.auth.mfa.listFactors();
      var stale = ((list.data && list.data.all) || []).filter(function (x) { return x.status !== 'verified'; });
      for (var i = 0; i < stale.length; i++) { try { await sb.auth.mfa.unenroll({ factorId: stale[i].id }); } catch (e) {} }
      var r = await sb.auth.mfa.enroll({ factorType: 'totp', issuer: ISSUER, friendlyName: 'TORQ ' + new Date().toISOString().slice(0, 16) });
      if (r.error) {
        mount('<span class="tmfa-badge">Security check</span><h2>Two-step sign-in required</h2><p>Couldn\'t start setup: ' + esc(r.error.message) + '</p><button class="tmfa-btn" onclick="location.reload()">Try again</button>' + foot(email));
        return;
      }
      var t = r.data.totp;
      mount('<span class="tmfa-badge">Required · one-time setup</span>' +
        '<h2>Set up two-step sign-in</h2>' +
        '<p>Every TORQ team account now needs a code from an authenticator app to sign in.</p>' +
        '<ol><li>Open an authenticator app (Google Authenticator, Microsoft Authenticator, Authy or 1Password).</li><li>Tap <b>+</b> and <b>scan this QR code</b>.</li><li>Type the 6-digit code it shows.</li></ol>' +
        '<div class="tmfa-qr"><img alt="QR code to scan with your authenticator app" src="' + esc(t.qr_code) + '"></div>' +
        '<details class="tmfa-key"><summary>Can\'t scan it? Type this key instead</summary><code>' + esc(t.secret) + '</code></details>' +
        '<form autocomplete="off"><input class="tmfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="6-digit code">' +
        '<button class="tmfa-btn" type="submit">Verify &amp; turn on</button><div class="tmfa-err" role="alert"></div></form>' + foot(email));
      wire(r.data.id);
    }

    function showChallenge(factor, email) {
      mode = 'challenge';
      mount('<span class="tmfa-badge">Two-step sign-in</span>' +
        '<h2>Enter your code</h2>' +
        '<p>Open your authenticator app and type the 6-digit code for <b>' + ISSUER + '</b>.</p>' +
        '<form autocomplete="off"><input class="tmfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="6-digit code">' +
        '<button class="tmfa-btn" type="submit">Verify</button><div class="tmfa-err" role="alert"></div></form>' +
        '<p style="margin:14px 0 0;font-size:12.5px">Lost your phone? Ask a TORQ admin to reset your two-step sign-in.</p>' + foot(email));
      wire(factor.id);
    }

    async function check() {
      if (busy) return; busy = true;
      try {
        var s = await getSession0();
        var session = s.data && s.data.session;
        if (!session) { close(); return; }
        var a = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
        if (!a.error && a.data && a.data.currentLevel === 'aal2') { close(); return; }
        if (mode) return; // already showing a step; don't reset it (and don't create a new QR)
        var email = session.user && session.user.email;
        var list = await sb.auth.mfa.listFactors();
        var verified = ((list.data && list.data.totp) || []).filter(function (x) { return x.status === 'verified'; });
        if (verified.length) showChallenge(verified[0], email); else await showEnroll(email);
      } catch (e) {
        console.warn('TORQ MFA check failed', e);
        mount('<span class="tmfa-badge">Security check</span><h2>Two-step sign-in required</h2><p>Couldn\'t check your sign-in. Check your connection.</p><button class="tmfa-btn" onclick="location.reload()">Try again</button>' + foot(''));
      } finally { busy = false; }
    }

    sb.auth.onAuthStateChange(function (ev) {
      if (ev === 'SIGNED_OUT') { close(); return; }
      if (ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION' || ev === 'TOKEN_REFRESHED') setTimeout(check, 0);
    });
    var start = function () { setTimeout(check, 0); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  };
})();
