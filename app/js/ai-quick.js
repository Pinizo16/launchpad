/**
 * Launchpad — IAs (bloque D2): chat rápido en el buscador de Inicio. Con «?» delante, Intro envía la consulta al
 * proveedor y modelo predeterminados (mismo endpoint ai/chat que el chat completo; sin herramientas ni protocolo) y la
 * respuesta aparece en streaming bajo el buscador. La conversación se guarda como una conversación normal del historial.
 * Lo carga js/ext.js solo la primera vez que se escribe «?» en el buscador (y solo si la pestaña IAs está activa y la
 * preferencia «Prefijo ?» está activada en Ajustes › IAs › Extras).
 */
(function () {
  'use strict';
  const I = window.LPI18n;
  const T = function (k) { const a = ['aix.' + k]; for (let i = 1; i < arguments.length; i++) a.push(arguments[i]); return I.t.apply(null, a); };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const apiUrl = (p) => 'api/index.php?path=' + encodeURIComponent(p);
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let panel = null, inputEl = null;
  let prefs = null, settings = null, loading = null;
  let busy = false, ctrl = null, voice = null;
  let chat = null;      // conversación en curso (formato de ai/chat-save)
  let savedMeta = null; // meta devuelta por el servidor al guardar

  async function json(path, body) {
    const r = await fetch(apiUrl(path), body === undefined ? { credentials: 'include' } : { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const t = await r.text();
    let d; try { d = JSON.parse(t); } catch (_) { throw new Error(t || ('HTTP ' + r.status)); }
    if (!r.ok) throw Object.assign(new Error(d.error || ('HTTP ' + r.status)), { code: d.code });
    return d;
  }
  function load() {
    if (!loading) {
      loading = Promise.all([json('ai/x/prefs'), json('ai/settings')]).then((r) => {
        prefs = r[0]; settings = r[1];
        try { localStorage.setItem('lp.aix.quick', prefs.quickPrefix === false ? '0' : '1'); } catch (_) { /* noop */ }
      }).catch((e) => { loading = null; throw e; });
    }
    return loading;
  }

  function ensurePanel(q) {
    inputEl = q;
    if (panel && panel.isConnected) return panel;
    panel = document.createElement('section');
    panel.className = 'aix-quick';
    panel.setAttribute('aria-label', T('quickTitle'));
    panel.hidden = true;
    const host = q.closest('form') || q.parentElement;
    host.insertAdjacentElement('afterend', panel);
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]'); if (!b) return;
      if (b.dataset.q === 'open') openInAi();
      else if (b.dataset.q === 'close') hide();
      else if (b.dataset.q === 'settings') window.LPExt.openAiSettings('providers');
      else if (b.dataset.q === 'stop' && ctrl) ctrl.abort();
    });
    return panel;
  }

  function providerFor() {
    const a = (settings && settings.active) || {};
    const list = (settings && settings.providers) || [];
    const keys = (settings && settings.keys) || {};
    let p = list.find((x) => x.id === a.providerId && keys[x.id]);
    if (!p) p = list.find((x) => keys[x.id]);
    if (!p) return null;
    return { prov: p, model: (p.id === a.providerId && a.model) || p.defaultModel || (p.models && p.models[0]) || '' };
  }

  function draw(state) {
    const hint = '<div class="aix-q-hint">' + esc(T('quickHint')) + '</div>';
    const head = '<div class="aix-q-head"><span class="aix-q-title">' + esc(T('quickTitle')) + '</span><span class="aix-q-sp"></span>' +
      (voiceBtnWanted() ? '<button type="button" class="aix-q-btn aix-q-mic" data-q="mic" aria-label="' + esc(T('voiceStart')) + '" title="' + esc(T('voiceStart')) + '"><span class="material-symbols-outlined" aria-hidden="true">mic</span></button>' : '') +
      '<button type="button" class="aix-q-btn" data-q="close" aria-label="' + esc(T('quickClose')) + '" title="' + esc(T('quickClose')) + '"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>';
    if (state === 'noprov') {
      panel.innerHTML = head + '<div class="aix-q-body">' + esc(T('quickNoProvider')) + ' <button type="button" class="aix-q-link" data-q="settings">' + esc(T('quickGoSettings')) + '</button></div>';
    } else if (state === 'idle') {
      panel.innerHTML = head + '<div class="aix-q-body">' + hint + '</div>';
    }
    panel.dataset.state = state;
    bindMic();
  }
  const voiceBtnWanted = () => !!(prefs && prefs.voice !== false && window.LPVoice && window.LPVoice.supported());
  function bindMic() {
    const mic = panel.querySelector('.aix-q-mic');
    if (!mic || !inputEl) return;
    // El dictado escribe en el propio buscador, tras el «?»; el prefijo se conserva
    const proxy = { get value() { return inputEl.value.slice(1); }, set value(v) { inputEl.value = '?' + v; }, dispatchEvent: (ev) => inputEl.dispatchEvent(ev) };
    voice = window.LPVoice.attach(proxy, mic, { t: T, lang: () => I.getLang() });
  }

  function show() { panel.hidden = false; }
  function hide() {
    if (ctrl) ctrl.abort();
    if (voice) voice.stop();
    if (panel) { panel.hidden = true; }
    chat = null; savedMeta = null;
  }

  async function update(q) {
    ensurePanel(q);
    try { await load(); } catch (e) { return; }
    if (prefs.quickPrefix === false) { // desactivado en Ajustes: el buscador vuelve a ser el de siempre
      hide();
      q.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (busy) return;
    await window.LPExt.load('aivoice').catch(() => null);
    if (q.value.charAt(0) !== '?') { hide(); return; }
    show();
    const want = !providerFor() ? 'noprov' : (!chat ? 'idle' : '');
    if (want && panel.dataset.state !== want) draw(want); // no se redibuja mientras se dicta
  }

  /* ---------- envío y streaming ---------- */
  async function submit(q) {
    ensurePanel(q);
    if (busy) return;
    const text = q.value.slice(1).trim();
    if (!text) return;
    try { await load(); } catch (e) { show(); panel.innerHTML = '<div class="aix-q-body err">' + esc(e.message) + '</div>'; return; }
    show();
    const pv = providerFor();
    if (!pv) { draw('noprov'); return; }
    await window.LPExt.load('aiproto').catch(() => null);
    const P = window.LPProtocol;
    const now = Date.now();
    if (!chat) {
      chat = { id: rid('c'), title: text.slice(0, 60), createdAt: now, pinned: false, providerId: pv.prov.id, model: pv.model, personaId: '', system: '', messages: [] };
    }
    chat.messages.push({ id: rid('m'), role: 'user', content: text, ts: now });
    const am = { id: rid('m'), role: 'assistant', content: '', ts: now, model: pv.model, provider: pv.prov.name };
    chat.messages.push(am);
    const hist = chat.messages.slice(0, -1).map((m) => ({ role: m.role, text: m.role === 'assistant' ? '<answer>' + m.content + '</answer>' : m.content }));
    const params = settings.params || {};
    const body = {
      providerId: pv.prov.id, model: pv.model, stream: true, reasoning: false, messages: hist,
      system: P ? P.buildSystem('', { plain: true, now: new Date() }) : 'Answer in the language of the user. Be accurate and concise.',
      params: { temperature: params.temperature == null ? null : params.temperature, maxTokens: params.maxTokens || null }
    };
    busy = true; savedMeta = null;
    ctrl = new AbortController();
    q.value = '?'; // listo para la siguiente pregunta
    paintAnswer(chat, '', true);
    let out = '', usage = null, err = '';
    const t0 = Date.now();
    try {
      const r = await fetch(apiUrl('ai/chat'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      if (!r.ok || !r.body) { let d = {}; try { d = await r.json(); } catch (_) { /* noop */ } throw new Error(d.error || ('HTTP ' + r.status)); }
      const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const x = await rd.read(); if (x.done) break;
        buf += dec.decode(x.value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.indexOf('data: ') === 0);
          if (!line) continue;
          let ev; try { ev = JSON.parse(line.slice(6)); } catch (_) { continue; }
          if (ev.t === 'delta') { out += ev.text; paintAnswer(chat, out, true); }
          else if (ev.t === 'usage') usage = { in: ev.in || 0, out: ev.out || 0 };
          else if (ev.t === 'error') err = ev.message || T('quickError');
        }
      }
    } catch (e) { if (e.name !== 'AbortError') err = e.message || T('quickError'); }
    busy = false; ctrl = null;
    am.content = out;
    am.ms = Date.now() - t0;
    if (usage) am.usage = usage;
    else if (out) am.usage = { in: Math.ceil(hist.reduce((n, m) => n + m.text.length, 0) / 4), out: Math.ceil(out.length / 4), est: true };
    if (!out && err) { chat.messages.splice(-2, 2); if (!chat.messages.length) chat = null; paintAnswer(null, '', false, err); return; }
    paintAnswer(chat, out, false, err);
    try {
      const s = await json('ai/chat-save', { chat: chat });
      savedMeta = s.meta || null;
    } catch (e) { savedMeta = null; paintAnswer(chat, out, false, T('quickNotSaved', e.message || '')); return; }
    paintAnswer(chat, out, false, err);
  }

  function renderMd(text) {
    // Solo texto escapado con saltos de línea: el render completo (Markdown) vive en la vista IAs
    return esc(text).replace(/\n/g, '<br>');
  }
  function paintAnswer(c, text, streaming, err) {
    if (!panel) return;
    const msgs = c ? c.messages.filter((m) => m.role === 'user' || m.content || streaming) : [];
    const last = msgs[msgs.length - 1];
    const conv = msgs.map((m, i) => '<div class="aix-q-msg ' + m.role + '">' + (m.role === 'user' ? '<div class="aix-q-q">' + esc(m.content) + '</div>' : '<div class="aix-q-a">' + renderMd(i === msgs.length - 1 ? text : m.content) + (streaming && m === last ? '<span class="aix-q-caret" aria-hidden="true"></span>' : '') + '</div>')).join('');
    const canOpen = !!(savedMeta && !streaming);
    panel.innerHTML =
      '<div class="aix-q-head"><span class="aix-q-title">' + esc(T('quickTitle')) + '</span><span class="aix-q-sp"></span>' +
      (streaming ? '<button type="button" class="aix-q-btn" data-q="stop">' + esc(T('quickStop')) + '</button>' : (voiceBtnWanted() ? '<button type="button" class="aix-q-btn aix-q-mic" data-q="mic" aria-label="' + esc(T('voiceStart')) + '" title="' + esc(T('voiceStart')) + '"><span class="material-symbols-outlined" aria-hidden="true">mic</span></button>' : '')) +
      '<button type="button" class="aix-q-btn primary" data-q="open"' + (canOpen ? '' : ' disabled') + '><span class="material-symbols-outlined" aria-hidden="true">open_in_new</span> ' + esc(T('quickOpen')) + '</button>' +
      '<button type="button" class="aix-q-btn" data-q="close" aria-label="' + esc(T('quickClose')) + '" title="' + esc(T('quickClose')) + '"><span class="material-symbols-outlined" aria-hidden="true">close</span></button></div>' +
      '<div class="aix-q-body" aria-live="polite">' + conv + (err ? '<div class="aix-q-err" role="alert">' + esc(err) + '</div>' : '') + '</div>';
    panel.dataset.state = streaming ? 'stream' : 'answer';
    if (!streaming) bindMic();
    const b = panel.querySelector('.aix-q-body'); if (b) b.scrollTop = b.scrollHeight;
  }

  /* ---------- continuar en la vista IAs ---------- */
  async function openInAi() {
    if (!savedMeta) return;
    const meta = savedMeta;
    const nav = document.querySelector('.nav-item[data-view="ai"]');
    if (!nav || nav.hidden) return;
    nav.click();
    hide();
    if (inputEl) { inputEl.value = ''; inputEl.dispatchEvent(new Event('input', { bubbles: true })); }
    for (let i = 0; i < 150; i++) { // espera a que la vista IAs esté cargada y arrancada
      const A = window.LPAI;
      if (A && A._ && A._.ctx && A._.ctx() && A._.st && A._.st.booted) {
        const K = A._;
        if (!K.st.chats.some((c) => c.id === meta.id)) K.st.chats.unshift(meta);
        K.renderSideList();
        const view = document.getElementById('view-ai');
        const el = Array.from(view.querySelectorAll('*')).find((n) => n.dataset && Object.keys(n.dataset).some((k) => n.dataset[k] === meta.id));
        if (el) el.click();
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  window.LPAIQuick = { update: update, submit: submit, hide: hide, visible: () => !!(panel && !panel.hidden) };
})();
