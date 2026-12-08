'use strict';
// Nachlese – Start der Web-App: Anmeldung, Teilen-Ziel, Wischgesten, Offline-Modus.

(function boot() {
  const login = $('#login');
  const status = $('#login-status');
  let email = '';

  function showLogin(msg, isErr) {
    $('#boot').hidden = true;
    document.body.classList.add('logged-out');
    login.hidden = false;
    status.className = 'status' + (isErr ? ' err' : '');
    status.textContent = msg || '';
    setTimeout(() => $('#login-email').focus(), 50);
  }
  function step(code) {
    $('#login-step-email').hidden = code;
    $('#login-step-code').hidden = !code;
    if (code) setTimeout(() => $('#login-code').focus(), 50);
  }

  async function sendCode() {
    email = $('#login-email').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status.className = 'status err'; status.textContent = 'Bitte gib eine gültige E-Mail-Adresse ein.'; return; }
    $('#login-send').disabled = true;
    status.className = 'status';
    status.textContent = 'Einen Moment …';
    try {
      await Backend.sendCode(email);
      $('#login-to').textContent = email;
      status.textContent = '';
      step(true);
    } catch (e) {
      status.className = 'status err';
      status.textContent = e.message;
    } finally { $('#login-send').disabled = false; }
  }
  async function verify() {
    const code = $('#login-code').value.replace(/\D/g, '');
    if (code.length < 6) { status.className = 'status err'; status.textContent = 'Der Code hat 6 Ziffern.'; return; }
    $('#login-verify').disabled = true;
    status.className = 'status';
    status.textContent = 'Wird geprüft …';
    try {
      await Backend.verifyCode(email, code);
      status.textContent = '';
      await enter();
    } catch (e) {
      status.className = 'status err';
      status.textContent = e.message;
    } finally { $('#login-verify').disabled = false; }
  }
  $('#login-form').addEventListener('submit', e => { e.preventDefault(); if ($('#login-step-code').hidden) sendCode(); else verify(); });
  $('#login-verify').addEventListener('click', verify);
  $('#login-code').addEventListener('input', e => { if (e.target.value.replace(/\D/g, '').length === 6) verify(); });
  $('#login-back').addEventListener('click', () => { step(false); status.textContent = ''; });

  let entered = false;
  async function enter() {
    if (entered) { location.reload(); return; }
    entered = true;
    login.hidden = true;
    document.body.classList.remove('logged-out');
    $('#boot').hidden = false;
    try {
      await init();
    } catch (e) {
      entered = false;
      if (e instanceof Backend.AuthError) { showLogin('Bitte melde dich erneut an.'); return; }
      $('#boot').hidden = true;
      toast('Laden fehlgeschlagen: ' + e.message);
      return;
    }
    $('#boot').hidden = true;
  }

  Backend.onAuthLost(() => showLogin('Du wurdest abgemeldet. Bitte melde dich erneut an.'));

  $('#btn-signout').addEventListener('click', async () => {
    if (!confirm('Wirklich abmelden? Deine Abos bleiben gespeichert – du siehst sie wieder, sobald du dich anmeldest.')) return;
    await Backend.signOut();
    location.reload();
  });

  // Teilen-Ziel (Android): „Teilen → Nachlese“ öffnet das Abo-Fenster mit der Adresse.
  const q = new URLSearchParams(location.search);
  const shared = q.get('url') || (/(https?:\/\/\S+)/.exec(q.get('text') || '') || [])[1];
  if (shared) {
    history.replaceState(null, '', location.pathname + '#subscribe=' + encodeURIComponent(shared));
  }

  const fromLink = Backend.takeSessionFromUrl();
  if (fromLink && fromLink.error) showLogin(fromLink.error, true);
  else if (Backend.signedIn) enter();
  else showLogin();
})();

// ---------- Wischgesten (Handy) ----------

(function gestures() {
  let sx = 0, sy = 0, st = 0, zone = null;
  document.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { zone = null; return; }
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; st = Date.now();
    if (!$('#panel').hidden && e.target.closest('.panel-sheet')) zone = 'panel';
    else if (document.body.classList.contains('drawer-open')) zone = 'drawer';
    else if (sx < 28 && MOBILE.matches) zone = 'edge';
    else zone = null;
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (!zone) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    const z = zone;
    zone = null;
    if (Date.now() - st > 700 || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    if (z === 'edge' && dx > 0) setDrawer(true);
    else if (z === 'drawer' && dx < 0) setDrawer(false);
    else if (z === 'panel') {
      // Nicht wischen, während jemand Text markiert oder in einer breiten Tabelle scrollt.
      if (String(window.getSelection()) || e.target.closest('pre, table, iframe, video')) return;
      document.querySelector(`#panel [data-pact="${dx < 0 ? 'next' : 'prev'}"]`)?.click();
    }
  }, { passive: true });
})();

// ---------- Offline ----------

function syncOnline() { document.body.classList.toggle('offline', !navigator.onLine); }
window.addEventListener('online', syncOnline);
window.addEventListener('offline', () => { syncOnline(); toast('Du bist offline. Bereits geladene Artikel kannst du weiterlesen.'); });
syncOnline();

$('#app-version').textContent = 'App-Version ' + NL_VERSION;

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Gibt es eine neue Version, lädt die App sich einmal selbst neu, damit sie sofort gilt.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(e => console.warn('Service Worker:', e));
}

// ---------- Aufklappmenüs auf dem Handy ----------
// Die Knopfleiste lässt sich dort seitlich scrollen und würde ein Menü darin abschneiden.
// Deshalb legen wir offene Menüs frei über die Seite, direkt unter ihren Knopf.
for (const d of document.querySelectorAll('details.menu')) {
  d.addEventListener('toggle', () => {
    const body = d.querySelector('.menu-body');
    if (!body) return;
    if (!d.open || !MOBILE.matches) { body.style.cssText = ''; return; }
    const r = d.querySelector('summary').getBoundingClientRect();
    const w = Math.min(body.offsetWidth || 260, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    body.style.cssText = `position:fixed;top:${Math.round(r.bottom + 6)}px;left:${Math.round(left)}px;right:auto;max-height:${Math.round(window.innerHeight - r.bottom - 24)}px;overflow-y:auto;z-index:70`;
  });
}
