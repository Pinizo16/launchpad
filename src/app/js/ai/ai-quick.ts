/**
 * Launchpad — IAs (bloque D2): chat rápido en el buscador de Inicio. Se activa con el botón «Chat rápido» (junto a «Ir»,
 * visible solo si hay al menos un proveedor de IA con clave). Intro envía la consulta al proveedor y modelo elegidos en
 * el propio panel (mismo endpoint ai/chat que el chat completo; sin herramientas ni protocolo) y la respuesta aparece en
 * streaming bajo el buscador con Markdown, tablas, código y LaTeX. La conversación se guarda como una normal del historial.
 * Lo carga js/core/ext.js (preferencia «Chat rápido» de Ajustes › IAs › Extras; el valor guardado sigue llamándose quickPrefix).
 */
(function () {
  'use strict';
  const I = window.LPI18n;
  const T: (...args: any[]) => any = function (k) { const a = ['aix.' + k]; for (let i = 1; i < arguments.length; i++) a.push(arguments[i]); return I.t.apply(null, a); };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const apiUrl = (p) => 'api/index.php?path=' + encodeURIComponent(p);
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let panel = null, inputEl = null;
  let prefs = null, settings = null, loading = null;
  let busy = false, ctrl = null, voice = null;
  let active = false;   // modo chat rápido activado con el botón
  let sel = null;       // {providerId, model} elegidos en el panel
  const SEL_KEY = 'lp.aix.quickSel';
  let chat = null;      // conversación en curso (formato de ai/chat-save)
  let savedMeta = null; // meta devuelta por el servidor al guardar

  async function json(path, body?) {
    const r = await fetch(apiUrl(path), body === undefined ? { credentials: 'include' } : { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const t = await r.text();
    let d; try { d = JSON.parse(t); } catch (_) { throw new Error(t || ('HTTP ' + r.status)); }
    if (!r.ok) throw Object.assign(new Error(d.error || ('HTTP ' + r.status)), { code: d.code });
    return d;
  }
  function load(force?) {
    if (force) loading = null;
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
    panel.addEventListener('change', (e) => {
      const el = e.target.closest('select[data-q]'); if (!el) return;
      const list = usable();
      if (el.dataset.q === 'prov') {
        const p = list.find((x) => x.id === el.value); if (!p) return;
        saveSel({ providerId: p.id, model: p.defaultModel || (p.models && p.models[0]) || '' });
      } else {
        const cur = providerFor(); if (!cur) return;
        saveSel({ providerId: cur.prov.id, model: el.value });
      }
      if (chat && !busy) { chat = null; savedMeta = null; } // otro modelo = conversación nueva
      draw(chat ? 'answer' : 'idle');
    });
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]'); if (!b) return;
      if (b.dataset.q === 'open') openInAi();
      else if (b.dataset.q === 'close') hide();
      else if (b.dataset.q === 'settings') window.LPExt.openAiSettings('providers');
      else if (b.dataset.q === 'stop' && ctrl) ctrl.abort();
    });
    return panel;
  }

  function usable() {
    const list = (settings && settings.providers) || [];
    const keys = (settings && settings.keys) || {};
    return list.filter((x) => keys[x.id]);
  }
  function providerFor() {
    const a = (settings && settings.active) || {};
    const list = usable();
    if (!list.length) return null;
    if (!sel) { try { sel = JSON.parse(localStorage.getItem(SEL_KEY) || 'null'); } catch (_) { sel = null; } }
    let p = sel && list.find((x) => x.id === sel.providerId);
    if (p) return { prov: p, model: sel.model || p.defaultModel || (p.models && p.models[0]) || '' };
    p = list.find((x) => x.id === a.providerId) || list[0];
    return { prov: p, model: (p.id === a.providerId && a.model) || p.defaultModel || (p.models && p.models[0]) || '' };
  }
  function saveSel(v) { sel = v; try { localStorage.setItem(SEL_KEY, JSON.stringify(v)); } catch (_) { /* noop */ } }
  /** ¿Hay un proveedor con clave y el chat rápido está activado en Ajustes? (lo usa ext.js para mostrar el botón) */
  async function refresh() {
    try { await load(true); } catch (_) { return false; }
    return prefs.quickPrefix !== false && usable().length > 0;
  }
  function selectsHtml() {
    const pv = providerFor(); if (!pv) return '';
    const provOpts = usable().map((x) => '<option value="' + esc(x.id) + '"' + (x.id === pv.prov.id ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('');
    const models = (pv.prov.models || []).slice();
    if (pv.model && models.indexOf(pv.model) < 0) models.unshift(pv.model);
    const modOpts = models.map((m) => '<option value="' + esc(m) + '"' + (m === pv.model ? ' selected' : '') + '>' + esc(m) + '</option>').join('');
    return '<select class="aix-q-sel" data-q="prov" aria-label="' + esc(T('quickProvider')) + '" title="' + esc(T('quickProvider')) + '">' + provOpts + '</select>' +
      '<select class="aix-q-sel" data-q="model" aria-label="' + esc(T('quickModel')) + '" title="' + esc(T('quickModel')) + '">' + (modOpts || '<option value="">—</option>') + '</select>';
  }

  function draw(state) {
    const hint = '<div class="aix-q-hint">' + esc(T('quickHint')) + '</div>';
    const head = '<div class="aix-q-head"><span class="aix-q-title">' + esc(T('quickTitle')) + '</span>' + selectsHtml() + '<span class="aix-q-sp"></span>' +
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
    // El dictado escribe directamente en el buscador
    const proxy = inputEl;
    voice = window.LPVoice.attach(proxy, mic, { t: T, lang: () => I.getLang() });
  }

  function show() { panel.hidden = false; }
  function hide() {
    if (ctrl) ctrl.abort();
    if (voice) voice.stop();
    if (panel) { panel.hidden = true; }
    chat = null; savedMeta = null; active = false;
  }
  /** Activa o desactiva el modo (botón «Chat rápido»). Devuelve el estado final. */
  async function toggle(q, on) {
    ensurePanel(q);
    if (!on) { hide(); return false; }
    active = true;
    await update(q);
    return active;
  }

  async function update(q) {
    ensurePanel(q);
    try { await load(); } catch (e) { return; }
    if (prefs.quickPrefix === false) { hide(); return; } // desactivado en Ajustes
    if (!active || busy) return;
    await Promise.all([window.LPExt.load('aivoice').catch(() => null), loadRich()]);
    show();
    const want = !providerFor() ? 'noprov' : (!chat ? 'idle' : '');
    if (want && panel.dataset.state !== want) draw(want); // no se redibuja mientras se dicta
  }

  /** Markdown + LaTeX + estilos del chat completo (se cargan solo al usar el chat rápido). */
  let richP = null;
  function loadRich() {
    if (!richP) {
      if (!document.getElementById('aiCss')) {
        const l = document.createElement('link'); l.id = 'aiCss'; l.rel = 'stylesheet';
        const sc = document.querySelector('script[src*="js/core/ext.js"]'); const v = sc ? ((sc as HTMLInputElement).src.split('?')[1] || '') : '';
        l.href = 'css/ai/ai.css' + (v ? '?' + v : ''); document.head.append(l);
      }
      richP = Promise.all([window.LPExt.load('aimd'), window.LPExt.load('aimath')]).catch(() => null);
    }
    return richP;
  }

  /* ---------- envío y streaming ---------- */
  async function submit(q) {
    ensurePanel(q);
    if (busy) return;
    const text = q.value.trim();
    if (!text) return;
    try { await load(); } catch (e) { show(); panel.innerHTML = '<div class="aix-q-body err">' + esc(e.message) + '</div>'; return; }
    show();
    const pv = providerFor();
    if (!pv) { draw('noprov'); return; }
    await Promise.all([window.LPExt.load('aiproto').catch(() => null), loadRich()]);
    const P = window.LPProtocol;
    const now = Date.now();
    if (!chat) {
      chat = { id: rid('c'), title: text.slice(0, 60), createdAt: now, pinned: false, providerId: pv.prov.id, model: pv.model, personaId: '', system: '', messages: [] };
    }
    chat.messages.push({ id: rid('m'), role: 'user', content: text, ts: now });
    const am = ({ id: rid('m'), role: 'assistant', content: '', ts: now, model: pv.model, provider: pv.prov.name } as Record<string, any>);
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
    q.value = ''; // listo para la siguiente pregunta
    q.dispatchEvent(new Event('input', { bubbles: true }));
    paintAnswer(chat, '', true);
    let out = '', usage = null, err = '';
    const t0 = Date.now();
    try {
      const r = await fetch(apiUrl('ai/chat'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      if (!r.ok || !r.body) { let d = ({} as Record<string, any>); try { d = await r.json(); } catch (_) { /* noop */ } throw new Error(d.error || ('HTTP ' + r.status)); }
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
    // Markdown completo (negritas, tablas, código, listas) y LaTeX con $…$ / $$…$$ (mismos módulos que la vista IAs)
    const MD = window.LPMarkdown;
    if (!MD) return esc(text).replace(/\n/g, '<br>');
    try {
      const px = window.LPMath ? window.LPMath.extract(text) : null;
      let h = MD.render(px ? px.text : text, { copyLabel: T('quickCopy') });
      if (px && px.count) h = px.restore(h);
      return h;
    } catch (_) { return esc(text).replace(/\n/g, '<br>'); }
  }
  function paintAnswer(c, text, streaming, err?) {
    if (!panel) return;
    const msgs = c ? c.messages.filter((m) => m.role === 'user' || m.content || streaming) : [];
    const last = msgs[msgs.length - 1];
    const conv = msgs.map((m, i) => '<div class="aix-q-msg ' + m.role + '">' + (m.role === 'user' ? '<div class="aix-q-q">' + esc(m.content) + '</div>' : '<div class="aix-q-a ai-md">' + renderMd(i === msgs.length - 1 ? text : m.content) + (streaming && m === last ? '<span class="aix-q-caret" aria-hidden="true"></span>' : '') + '</div>')).join('');
    const canOpen = !!(savedMeta && !streaming);
    panel.innerHTML =
      '<div class="aix-q-head"><span class="aix-q-title">' + esc(T('quickTitle')) + '</span>' + (streaming ? '' : selectsHtml()) + '<span class="aix-q-sp"></span>' +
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

  window.LPAIQuick = { update: update, submit: submit, hide: hide, toggle: toggle, refresh: refresh, visible: () => !!(panel && !panel.hidden) };
})();
