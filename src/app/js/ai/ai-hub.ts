/**
 * Launchpad — IAs (bloque D0): la configuración de IA vive en Ajustes generales › IAs.
 * Este módulo (carga bajo demanda desde js/core/ext.js, solo al abrir esa pestaña o el engranaje de la vista IAs):
 *   - carga el núcleo de IA (ai.js, ai-settings.js…) si aún no está cargado y lo inicializa sin mostrar la vista;
 *   - monta ahí la pantalla de ai-settings.js (proveedores, parámetros, personas, datos) SIN duplicarla: se crea con su
 *     función de siempre y se traslada su contenido a la pestaña de Ajustes;
 *   - añade dos subpestañas: «Extras» (prefijo ?, dictado, herramienta de noticias) y «Consumo y precios».
 * patch() redirige el engranaje de la vista IAs a esta pestaña.
 */
(function () {
  'use strict';
  const I = window.LPI18n;
  const T: (...args: any[]) => any = function (k) { const a = ['aix.' + k]; for (let i = 1; i < arguments.length; i++) a.push(arguments[i]); return I.t.apply(null, a); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const AI_FILES = ['ai-md', 'ai-protocol', 'ai-docs', 'ai-math', 'ai-context', 'ai-tools', 'ai', 'ai-settings'];
  const GLOBAL_OF = { 'ai-md': 'LPMarkdown', 'ai-protocol': 'LPProtocol', 'ai-docs': 'LPAIDocs', 'ai-math': 'LPMath', 'ai-context': 'LPContext', 'ai-tools': 'LPAITools', 'ai': 'LPAI' };

  const apiUrl = (p) => 'api/index.php?path=' + encodeURIComponent(p);
  async function parse(r) {
    const text = await r.text();
    let d;
    try { d = JSON.parse(text); } catch (_) { throw new Error(text || ('HTTP ' + r.status)); }
    if (!r.ok) { const e = new Error(d.error || d.message || ('HTTP ' + r.status)); (e as any).code = d.code || r.status; (e as any).data = d; throw e; }
    return d;
  }
  const api = {
    get: (p) => fetch(apiUrl(p), { credentials: 'include' }).then(parse),
    post: (p, body) => fetch(apiUrl(p), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(parse),
    driveList: (folderId, pageToken) => fetch(apiUrl('drive/list') + '&folderId=' + encodeURIComponent(folderId || 'root') + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), { credentials: 'include' }).then(parse)
  };
  function toast(msg, type?, opts?) {
    const c = document.getElementById('toastContainer');
    if (!c) return { update() {}, dismiss() {} };
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'success'); el.textContent = msg; c.appendChild(el);
    let t = null;
    const arm = () => { clearTimeout(t); t = setTimeout(() => el.remove(), 3200); };
    if (!(opts && opts.sticky)) arm();
    return { update(m, ty) { el.className = 'toast ' + (ty || 'success'); el.textContent = m; arm(); }, dismiss() { clearTimeout(t); el.remove(); } };
  }
  let me = null;
  const suffix = (() => { const s = document.querySelector('script[src*="js/core/app.js"]'); const v = s ? ((s as HTMLInputElement).src.split('?')[1] || '') : ''; return v ? '?' + v : ''; })();

  /* ---------- núcleo de IA ---------- */
  let corePromise = null;
  const coreReady = () => !!(window.LPAI && window.LPAI._ext && window.LPAI._ext.openSettings && window.LPAI._);
  function loadCore() {
    if (coreReady()) return Promise.resolve();
    if (!corePromise) {
      if (!document.getElementById('aiCss')) {
        const l = document.createElement('link'); l.id = 'aiCss'; l.rel = 'stylesheet'; l.href = 'css/ai/ai.css' + suffix; document.head.append(l);
      }
      corePromise = new Promise<void>((resolve, reject) => {
        const todo = AI_FILES.filter((f) => !(GLOBAL_OF[f] && window[GLOBAL_OF[f]] && f !== 'ai'));
        let pending = todo.length;
        if (!pending) { resolve(); return; }
        todo.forEach((f) => {
          const sc = document.createElement('script');
          sc.src = 'js/ai/' + f + '.js' + suffix; sc.async = false; // conserva el orden de ejecución
          sc.onload = () => { if (--pending === 0) resolve(); };
          sc.onerror = () => { corePromise = null; reject(new Error(T('hubLoadFail', f))); };
          document.head.append(sc);
        });
      });
    }
    return corePromise.then(() => { if (!coreReady()) throw new Error(T('hubLoadFail', 'ai')); });
  }
  async function ready() {
    await window.LPExt.load('aix');
    await loadCore();
    const K = window.LPAI._;
    if (!K.ctx()) {
      if (!me) { try { me = await api.get('me'); } catch (_) { me = {}; } }
      window.LPAI.init({ lang: () => I.getLang(), toast: toast, api: api, apiUrl: apiUrl, parse: parse, user: () => me });
    }
    for (let i = 0; i < 200 && !K.st.booted; i++) { if (K.st.bootError) throw K.st.bootError; await sleep(100); }
    if (!K.st.booted) throw new Error(T('hubTimeout'));
    await window.LPAIExt.loadPrefs();
    patch();
    return K;
  }

  /** El engranaje de la vista IAs y los avisos «configura un proveedor» abren Ajustes › IAs (no el diálogo propio). */
  function patch() {
    const A = window.LPAI;
    if (!A || !A._ext || !A._ext.openSettings || A._ext.__aixPatched) return;
    A._ext.__aixPatched = true;
    A._ext.openSettingsDialog = A._ext.openSettings;
    A._ext.openSettings = function (tab) { if (!window.LPExt.openAiSettings(tab)) return A._ext.openSettingsDialog(tab); };
  }

  /* ---------- preferencias ---------- */
  const U = () => window.LPAIExt.util;
  const prefs = () => window.LPAIExt.prefs();
  async function savePrefs(patchObj) {
    const next = Object.assign({}, prefs(), patchObj);
    const r = await window.LPAI._.apiPost('ai/x/prefs', next);
    window.LPAIExt.setPrefs(r);
    return r;
  }
  const sw = (id, label, on, dis?) => '<label class="ai-switch"><span>' + esc(label) + '</span><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + (dis ? ' disabled' : '') + '></label>';

  function renderExtras(panel) {
    const p = prefs();
    const sup = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    panel.innerHTML =
      '<div class="ai-field"><div class="lb">' + esc(T('exQuickTitle')) + '</div>' + sw('aixQuick', T('exQuick'), p.quickPrefix !== false) +
      '<div class="ai-help">' + esc(T('exQuickHelp')) + '</div></div>' +
      '<div class="ai-field"><div class="lb">' + esc(T('exVoiceTitle')) + '</div>' + sw('aixVoice', T('exVoice'), p.voice !== false, !sup) +
      '<div class="ai-help">' + esc(sup ? T('exVoiceHelp') : T('exVoiceUnsupported')) + '</div>' +
      '<div class="ai-help">' + esc(T('exVoicePrivacy')) + '</div></div>' +
      '<div class="ai-field"><div class="lb">' + esc(T('exNewsTitle')) + '</div>' + sw('aixNews', T('exNews'), p.news !== false) +
      '<div class="ai-help">' + esc(T('exNewsHelp')) + '</div></div>';
  }
  function bindExtras(panel) {
    panel.addEventListener('change', async (e) => {
      const map = { aixQuick: 'quickPrefix', aixVoice: 'voice', aixNews: 'news' };
      const k = map[e.target.id];
      if (!k) return;
      try { await savePrefs({ [k]: !!e.target.checked }); toast(T('saved')); } catch (er) { e.target.checked = !e.target.checked; toast(er.message, 'error'); }
    });
  }

  /* ---------- consumo y precios ---------- */
  async function renderUsage(panel) {
    const K = window.LPAI._;
    panel.innerHTML = '<div class="ai-skel"></div>';
    let rows;
    try { rows = (await K.apiGet('ai/x/usage')).rows || []; } catch (e) { panel.innerHTML = '<div class="ai-empty-side">' + esc(e.message) + '</div>'; return; }
    const u = U();
    const provs = (K.st.settings && K.st.settings.providers) || [];
    const pname = (id) => { const p = provs.find((x) => x.id === id); return p ? p.name : id; };
    const months = Array.from(new Set(rows.map((r) => r.month))).sort().reverse();
    let month = panel.dataset.month && months.indexOf(panel.dataset.month) >= 0 ? panel.dataset.month : (months[0] || '');
    const monthLabel = (m) => { const [y, mo] = m.split('-'); return new Date(+y, +mo - 1, 1).toLocaleDateString(u.locale(), { month: 'long', year: 'numeric' }); };
    const cur = prefs().currency || '$';

    function table() {
      const list = rows.filter((r) => r.month === month);
      if (!list.length) return '<div class="ai-empty-side">' + esc(T('usEmpty')) + '</div>';
      let tin = 0, tout = 0, n = 0, aux = 0, cost = 0, allPriced = true, est = false;
      const byProv = {};
      list.forEach((r) => {
        tin += r.in; tout += r.out; n += r.n; aux += r.aux; if (r.est) est = true;
        const c = u.costOf(r.providerId, r.model, r.in, r.out);
        if (c == null) allPriced = false; else cost += c;
        (byProv[r.providerId] = byProv[r.providerId] || []).push([r, c]);
      });
      const tr = (r, c) => '<tr><td>' + esc(r.model) + (r.est ? ' <span class="ai-badge warn" title="' + esc(T('usEstTitle')) + '">~</span>' : '') + '</td><td class="num">' + u.fmtNum(r.n) + '</td><td class="num">' + u.fmtNum(r.in) + '</td><td class="num">' + u.fmtNum(r.out) + '</td><td class="num">' + (c == null ? '—' : esc(u.fmtCost(c, cur))) + '</td></tr>';
      let h = '<div class="aix-table-wrap"><table class="aix-table"><thead><tr><th>' + esc(T('usModel')) + '</th><th class="num">' + esc(T('usCalls')) + '</th><th class="num">' + esc(T('usIn')) + '</th><th class="num">' + esc(T('usOut')) + '</th><th class="num">' + esc(T('usCost')) + '</th></tr></thead><tbody>';
      Object.keys(byProv).forEach((pid) => {
        let pi = 0, po = 0, pc = 0, ok = true;
        byProv[pid].forEach(([r, c]) => { pi += r.in; po += r.out; if (c == null) ok = false; else pc += c; });
        h += '<tr class="aix-prov"><th colspan="2">' + esc(pname(pid)) + '</th><td class="num">' + u.fmtNum(pi) + '</td><td class="num">' + u.fmtNum(po) + '</td><td class="num">' + (ok ? esc(u.fmtCost(pc, cur)) : '—') + '</td></tr>';
        byProv[pid].forEach(([r, c]) => { h += tr(r, c); });
      });
      h += '</tbody><tfoot><tr><th colspan="2">' + esc(T('usTotal')) + '</th><td class="num">' + u.fmtNum(tin) + '</td><td class="num">' + u.fmtNum(tout) + '</td><td class="num">' + (allPriced ? esc(u.fmtCost(cost, cur)) : '—') + '</td></tr></tfoot></table></div>';
      h += '<div class="ai-help">' + esc(T('usNote', u.fmtNum(n), u.fmtNum(aux))) + (est ? ' ' + esc(T('usEstNote')) : '') + (allPriced ? '' : ' ' + esc(T('usNoPriceNote'))) + '</div>';
      return h;
    }

    // Filas de precios: modelos con consumo + modelo predeterminado de cada proveedor + los añadidos a mano
    const keys = new Set(Object.keys(prefs().prices || {}));
    rows.forEach((r) => keys.add(r.providerId + '|' + r.model));
    provs.forEach((p) => { if (p.defaultModel) keys.add(p.id + '|' + p.defaultModel); });
    const priceRows = Array.from(keys).filter((k) => provs.some((p) => p.id === k.split('|')[0])).sort().map((k) => {
      const [pid, ...rest] = k.split('|'); const model = rest.join('|'); const pr = (prefs().prices || {})[k] || {};
      return '<tr><td>' + esc(pname(pid)) + '</td><td>' + esc(model) + '</td>' +
        '<td><input type="number" min="0" step="any" inputmode="decimal" class="aix-price" data-k="' + esc(k) + '" data-f="in" value="' + (pr.in != null ? esc(pr.in) : '') + '" aria-label="' + esc(T('prIn') + ' ' + model) + '"></td>' +
        '<td><input type="number" min="0" step="any" inputmode="decimal" class="aix-price" data-k="' + esc(k) + '" data-f="out" value="' + (pr.out != null ? esc(pr.out) : '') + '" aria-label="' + esc(T('prOut') + ' ' + model) + '"></td></tr>';
    }).join('');
    const provOpts = provs.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');

    panel.innerHTML =
      '<div class="ai-field"><div class="ai-row"><div class="lb grow">' + esc(T('usTitle')) + '</div>' +
      (months.length ? '<select id="aixMonth" aria-label="' + esc(T('usMonth')) + '">' + months.map((m) => '<option value="' + m + '"' + (m === month ? ' selected' : '') + '>' + esc(monthLabel(m)) + '</option>').join('') + '</select>' : '') + '</div>' +
      '<div id="aixUsageTable">' + table() + '</div></div>' +
      '<div class="ai-field"><div class="lb">' + esc(T('prTitle')) + '</div><div class="ai-help">' + esc(T('prHelp')) + '</div>' +
      '<div class="ai-row"><label for="aixCur" class="ai-help">' + esc(T('prCurrency')) + '</label><input type="text" id="aixCur" maxlength="4" value="' + esc(cur) + '" class="aix-cur"></div>' +
      '<div class="aix-table-wrap"><table class="aix-table"><thead><tr><th>' + esc(T('prProvider')) + '</th><th>' + esc(T('usModel')) + '</th><th>' + esc(T('prIn')) + '</th><th>' + esc(T('prOut')) + '</th></tr></thead><tbody>' + (priceRows || '<tr><td colspan="4">' + esc(T('prNone')) + '</td></tr>') + '</tbody></table></div>' +
      (provs.length ? '<div class="ai-row aix-add"><select id="aixAddProv" aria-label="' + esc(T('prProvider')) + '">' + provOpts + '</select><input type="text" id="aixAddModel" placeholder="' + esc(T('prAddModel')) + '" maxlength="120" spellcheck="false"><button type="button" class="secondary-btn" id="aixAdd">' + esc(T('prAdd')) + '</button></div>' : '') +
      '</div>' +
      '<div class="ai-row"><button type="button" class="danger-btn" id="aixReset">' + esc(T('usReset')) + '</button></div>';

    const q = (s) => panel.querySelector(s);
    const mSel = q('#aixMonth');
    if (mSel) mSel.addEventListener('change', () => { month = mSel.value; panel.dataset.month = month; q('#aixUsageTable').innerHTML = table(); });
    let tm = 0;
    const commit = async (el) => {
      const prices = Object.assign({}, prefs().prices || {});
      const k = el.dataset.k; const f = el.dataset.f;
      const row = Object.assign({ in: null, out: null }, prices[k] || {});
      row[f] = el.value === '' ? null : Math.max(0, parseFloat(el.value));
      if (row[f] != null && isNaN(row[f])) row[f] = null;
      if (row.in == null && row.out == null) delete prices[k]; else prices[k] = row;
      try { await savePrefs({ prices: prices }); q('#aixUsageTable').innerHTML = table(); } catch (e) { toast(e.message, 'error'); }
    };
    panel.addEventListener('change', (e) => { if (e.target.classList.contains('aix-price')) { clearTimeout(tm); tm = setTimeout(() => commit(e.target), 200); } });
    q('#aixCur').addEventListener('change', async (e) => { try { await savePrefs({ currency: e.target.value.trim() || '$' }); renderUsage(panel); } catch (er) { toast(er.message, 'error'); } });
    const add = q('#aixAdd');
    if (add) add.addEventListener('click', async () => {
      const model = q('#aixAddModel').value.trim();
      if (!model || /[^A-Za-z0-9._:/@+\-]/.test(model)) { toast(T('prBadModel'), 'error'); return; }
      const prices = Object.assign({}, prefs().prices || {});
      const k = q('#aixAddProv').value + '|' + model;
      if (!prices[k]) prices[k] = { in: 0, out: 0 };
      try { await savePrefs({ prices: prices }); renderUsage(panel); } catch (e) { toast(e.message, 'error'); }
    });
    q('#aixReset').addEventListener('click', async () => {
      if (!await K.confirmDlg(T('usResetQ'), { danger: true, ok: T('usReset') })) return;
      try { await K.apiPost('ai/x/usage-reset', { confirm: true }); toast(T('saved')); renderUsage(panel); } catch (e) { toast(e.message, 'error'); }
    });
  }

  /* ---------- montaje en Ajustes › IAs ---------- */
  function addExtraTabs(tabsEl, box) {
    const panel = document.createElement('div');
    panel.className = 'aix-panel'; panel.style.display = 'none';
    box.parentNode.insertBefore(panel, box.nextSibling);
    let boundExtras = false;
    const defs = [['extras', 'tabExtras'], ['usage', 'tabUsage']];
    const addBtns = () => defs.forEach((d) => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.xtab = d[0]; b.textContent = T(d[1]);
      tabsEl.appendChild(b);
    });
    function show(id) {
      box.style.display = id ? 'none' : '';
      panel.style.display = id ? '' : 'none';
      tabsEl.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.xtab === id));
      if (id === 'extras') { renderExtras(panel); if (!boundExtras) { bindExtras(panel); boundExtras = true; } }
      else if (id === 'usage') renderUsage(panel);
    }
    tabsEl.addEventListener('click', (e) => { const x = e.target.closest('[data-xtab]'); if (x) show(x.dataset.xtab); });
    // ai-settings.js redibuja sus pestañas al cambiar de una a otra: se reponen las nuestras y se vuelve a su contenido
    new MutationObserver(() => { if (!tabsEl.querySelector('[data-xtab]')) { box.style.display = ''; panel.style.display = 'none'; addBtns(); } }).observe(tabsEl, { childList: true });
    addBtns();
    return show;
  }

  async function mount(container) {
    container.innerHTML = '<div class="ai-skel"></div><div class="ai-skel"></div>';
    let K;
    try { K = await ready(); } catch (e) {
      container.innerHTML = '<div class="ai-empty-side">' + esc(e.message || T('hubTimeout')) + '<br><br><button type="button" class="secondary-btn" data-retry>' + esc(T('retry')) + '</button></div>';
      const r = container.querySelector('[data-retry]'); if (r) r.addEventListener('click', () => mount(container));
      return;
    }
    const sub = window.LPExt.aiSub || '';
    window.LPExt.aiSub = '';
    const real = ['providers', 'params', 'personas', 'data'].indexOf(sub) >= 0 ? sub : 'providers';
    // La pantalla de siempre (ai-settings.js): se crea con su función y se traslada su contenido; su ventana se descarta
    const h = window.LPAI._ext.openSettingsDialog(real);
    const tabsEl = h.el.querySelector('.ai-tabs');
    const body = h.body;
    const wrap = document.createElement('div');
    wrap.className = 'ai-dlg wide aix-embedded';
    wrap.append(tabsEl, body);
    container.innerHTML = '';
    container.appendChild(wrap);
    h.close();
    const show = addExtraTabs(tabsEl, body.querySelector('#aiSetBody'));
    if (sub === 'extras' || sub === 'usage') show(sub);
  }

  window.LPAIHub = { mount: mount, patch: patch };
})();
