/**
 * Launchpad — Pestaña de IAs: diálogo de ajustes (proveedores, parámetros, personas, datos).
 * Depende de ai.js (window.LPAI._).
 */
(function () {
  'use strict';
  const A = window.LPAI;
  if (!A || !A._) return;
  const K = A._;
  const st = K.st;
  const T = K.T;
  const esc = K.esc;
  const ic = K.ic;

  // Textos de esta pantalla: i18n/es/general.json y i18n/en/general.json (prefijo "ai.")

  const OR_FREE_MODELS = [
    'openrouter/free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'nvidia/nemotron-3.5-lightning:free',
    'liquid/lfm-3-1.7b:free'
  ];
  const PRESETS = [
    { id: 'openai', name: 'OpenAI', type: 'openai', base: 'https://api.openai.com/v1', models: ['gpt-4o', 'gpt-4o-mini'], keyUrl: 'https://platform.openai.com/api-keys', group: 'paid' },
    { id: 'anthropic', name: 'Anthropic (Claude)', type: 'anthropic', base: 'https://api.anthropic.com/v1', models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'], keyUrl: 'https://console.anthropic.com/settings/keys', group: 'paid' },
    { id: 'gemini', name: 'Google Gemini', type: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-flash', 'gemini-2.5-pro'], keyUrl: 'https://aistudio.google.com/apikey', group: 'paid' },
    { id: 'mistral', name: 'Mistral', type: 'openai', base: 'https://api.mistral.ai/v1', models: [], keyUrl: 'https://console.mistral.ai/api-keys', group: 'paid' },
    { id: 'deepseek', name: 'DeepSeek', type: 'openai', base: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'], keyUrl: 'https://platform.deepseek.com/api_keys', group: 'paid' },
    { id: 'xai', name: 'xAI (Grok)', type: 'openai', base: 'https://api.x.ai/v1', models: [], keyUrl: 'https://console.x.ai', group: 'paid' },
    { id: 'together', name: 'Together AI', type: 'openai', base: 'https://api.together.xyz/v1', models: [], keyUrl: 'https://api.together.ai/settings/api-keys', group: 'paid' },
    { id: 'perplexity', name: 'Perplexity', type: 'openai', base: 'https://api.perplexity.ai', models: ['sonar', 'sonar-pro'], keyUrl: 'https://www.perplexity.ai/settings/api', group: 'paid' },
    { id: 'openrouter', name: 'OpenRouter', type: 'openai', base: 'https://openrouter.ai/api/v1', models: OR_FREE_MODELS.slice(), keyUrl: 'https://openrouter.ai/keys', group: 'free', simple: true, openRouterCatalog: 'free', defaultModel: 'openrouter/free' },
    { id: 'groq', name: 'Groq', type: 'openai', base: 'https://api.groq.com/openai/v1', models: [], keyUrl: 'https://console.groq.com/keys', group: 'free' },
    { id: 'otros', name: '', type: 'custom', base: '', models: [], keyUrl: '', group: 'free',
      custom: { url: '', method: 'POST', entryType: 'application/json', code: '', responsePath: '', simple: false } },
    { id: 'custom', name: '', type: 'openai', base: '', models: [], keyUrl: '', group: 'paid' }
  ];
  const presetName = (p) => (p.id === 'custom' ? T('sCustom') : (p.id === 'otros' ? T('cuOthers') : p.name));
  const modelLabel = (id) => (id === 'openrouter/free' ? T('sOrAuto') : id);
  Object.defineProperty(PRESETS, 'forUi', { value: () => PRESETS.map((p) => ({ id: p.id, name: presetName(p), group: p.group || 'paid', simple: !!p.simple })) });
  const orModelCache = { ts: 0, list: null };

  /* ---------- persistencia ---------- */
  async function saveSettings() {
    const s = st.settings;
    const d = await K.apiPost('ai/settings', {
      providers: s.providers, active: s.active, params: s.params, personas: s.personas, activePersona: s.activePersona,
      autoTitle: s.autoTitle, showReasoning: s.showReasoning, streaming: s.streaming, enterToSend: s.enterToSend, tools: s.tools, search: s.search,
      insights: s.insights || { items: [], ts: 0 }
    });
    // Conservar insights si el servidor no los devolvió
    const prevIns = s.insights;
    st.settings = d;
    if (!st.settings.insights || !Array.isArray(st.settings.insights.items)) {
      st.settings.insights = prevIns || { items: [], ts: 0 };
    }
    st.keys = d.keys || {};
    try { document.dispatchEvent(new CustomEvent('lp:ai-config')); } catch (_) { /* noop */ }
    return d;
  }

  async function refreshModels(providerId) {
    const p = K.provById(providerId);
    if (!p) return 0;
    if ((p.preset === 'openrouter' || /openrouter\.ai/i.test(p.baseUrl || '')) && p.openRouterCatalog !== 'all') {
      p.openRouterCatalog = 'free';
      p.models = OR_FREE_MODELS.slice();
      if (!p.defaultModel || OR_FREE_MODELS.indexOf(p.defaultModel) < 0) p.defaultModel = 'openrouter/free';
      await saveSettings();
      return p.models.length;
    }
    const d = await K.apiGet('ai/models', { provider: providerId });
    const rows = d.models || [];
    const ids = rows.map((m) => m.id).slice(0, 300);
    if ((p.preset === 'openrouter' || /openrouter\.ai/i.test(p.baseUrl || ''))) {
      orModelCache.ts = Date.now();
      orModelCache.list = rows.slice(0, 300);
    }
    p.models = ids;
    if (!p.defaultModel) p.defaultModel = ids[0] || '';
    else if (ids.length && ids.indexOf(p.defaultModel) < 0) {
      /* conservar id elegido aunque no esté en lista; se avisa en UI */
    }
    await saveSettings();
    return ids.length;
  }

  /* ---------- formulario de proveedor ---------- */
  function isOpenRouterProv(p, preset) {
    if (preset && preset.id === 'openrouter') return true;
    if (p && (p.preset === 'openrouter' || /openrouter\.ai/i.test(p.baseUrl || ''))) return true;
    return false;
  }

  /** Plantilla de código por defecto del proveedor «Otros» (estilo Guzzle). Solo se LEE: nunca se ejecuta. */
  const DEFAULT_CODE = [
    '$client = new GuzzleHttp\\Client();',
    '',
    '$response = $client->request(\'{{request-type}}\', \'{{web}}\', [',
    '  \'headers\' => [',
    '    \'Content-Type\' => \'{{entry-type}}\',',
    '    \'x-api-key\' => \'{{token}}\'',
    '  ],',
    '  \'json\' => [',
    '    \'message\' => \'{{prompt}}\',',
    '    \'markdown\' => true,',
    '    \'web_search\' => false,',
    '    \'return_raw_html\' => false',
    '  ]',
    ']);'
  ].join('\n');
  const phpStr = (x) => "'" + String(x).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  function phpLit(v, ind) {
    const pad = '  '.repeat(ind + 1), pad0 = '  '.repeat(ind);
    if (Array.isArray(v)) return v.length ? '[\n' + v.map((x) => pad + phpLit(x, ind + 1)).join(',\n') + '\n' + pad0 + ']' : '[]';
    if (v && typeof v === 'object') { const k = Object.keys(v); return k.length ? '[\n' + k.map((key) => pad + phpStr(key) + ' => ' + phpLit(v[key], ind + 1)).join(',\n') + '\n' + pad0 + ']' : '[]'; }
    if (typeof v === 'string') return phpStr(v);
    return v === null ? 'null' : String(v);
  }
  /** Convierte una plantilla antigua (cabeceras + cuerpo) al formato de código, para poder editarla. */
  function legacyToCode(c) {
    const headers = {};
    String(c.headers || '').split(/\r?\n/).forEach((l) => { const m = l.match(/^\s*([^:\s]+)\s*:\s*(.*)$/); if (m) headers[m[1]] = m[2].replace(/\{\{\s*key\s*\}\}/g, '{{token}}'); });
    const opts = [];
    if (Object.keys(headers).length) opts.push("  'headers' => " + phpLit(headers, 1));
    const bt = c.bodyType || 'json';
    let body = null;
    if (bt === 'json' || bt === 'query') { try { body = JSON.parse(c.body || '{}'); } catch (_) { body = {}; } }
    if (bt === 'json') opts.push("  'json' => " + phpLit(body, 1));
    else if (bt === 'query') opts.push("  'query' => " + phpLit(body, 1));
    else if (bt === 'form') { const o = {}; String(c.body || '').split('&').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); }); opts.push("  'form_params' => " + phpLit(o, 1)); }
    else if (c.body) opts.push("  'body' => " + phpStr(c.body));
    return "$client = new GuzzleHttp\\Client();\n\n$response = $client->request('{{request-type}}', '{{web}}', [\n" + opts.join(',\n') + '\n]);';
  }

  function openProviderForm(arg) {
    let cur = arg && typeof arg === 'object' ? K.provById(arg.id) : null;
    const preset = cur ? (PRESETS.find((x) => x.id === cur.preset) || PRESETS[PRESETS.length - 1]) : (PRESETS.find((x) => x.id === arg) || PRESETS[PRESETS.length - 1]);
    const isOR = isOpenRouterProv(cur, preset);
    const baseModels = isOR
      ? ((cur && cur.openRouterCatalog === 'all' && cur.models && cur.models.length) ? cur.models.slice() : OR_FREE_MODELS.slice())
      : ((cur && cur.models) ? cur.models.slice() : preset.models.slice());
    const defModel = isOR
      ? ((cur && cur.defaultModel) ? cur.defaultModel : 'openrouter/free')
      : ((cur && cur.defaultModel) || (preset.models[0] || ''));
    const v = cur || {
      name: presetName(preset), type: preset.type, baseUrl: preset.base,
      models: baseModels, defaultModel: defModel,
      openRouterCatalog: isOR ? 'free' : ''
    };
    if (isOR && !cur) {
      v.models = OR_FREE_MODELS.slice();
      v.defaultModel = 'openrouter/free';
      v.openRouterCatalog = 'free';
    }
    if (isOR && cur && !cur.openRouterCatalog) {
      v.openRouterCatalog = 'free';
      if (!v.models || !v.models.length) v.models = OR_FREE_MODELS.slice();
      if (!v.defaultModel) v.defaultModel = 'openrouter/free';
    }
    const isCustom = v.type === 'custom';
    const cu0 = (cur && cur.custom) || preset.custom || {};
    const cu = Object.assign({ url: '', method: 'POST', entryType: 'application/json', code: '', responsePath: '', simple: false }, cu0);
    if (!cu.code) cu.code = (cu0.headers !== undefined || cu0.body !== undefined) ? legacyToCode(cu0) : DEFAULT_CODE;
    if (cu0.bodyType && !cu0.entryType) cu.entryType = ({ json: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain' })[cu0.bodyType] || 'application/json';
    if (Array.isArray(cu0.plainModels) && cu0.plainModels.length) cu.simple = true;
    const customHead = isCustom ? (
      '<input type="hidden" id="aiPvType" value="custom"></div>' +
      '<input type="hidden" id="aiPvBase" value="' + esc(v.baseUrl || '') + '">' +
      '<div class="ai-field"><label for="aiCuUrl">' + esc(T('cuWeb')) + '</label><input type="url" id="aiCuUrl" value="' + esc(cu.url) + '" placeholder="https://…" spellcheck="false" autocomplete="off"></div>'
    ) : '';
    const opt = (val, sel, label) => '<option value="' + esc(val) + '"' + (sel === val ? ' selected' : '') + '>' + esc(label) + '</option>';
    const customTail = isCustom ? (
      '<div class="ai-row"><div class="ai-field grow"><label for="aiCuMethod">' + esc(T('cuMethod')) + '</label><select id="aiCuMethod">' + opt('POST', cu.method, 'POST') + opt('GET', cu.method, 'GET') + '</select></div>' +
      '<div class="ai-field grow"><label for="aiCuEntry">' + esc(T('cuEntry')) + '</label><select id="aiCuEntry">' + opt('application/json', cu.entryType, T('cuEntry_json')) + opt('application/x-www-form-urlencoded', cu.entryType, T('cuEntry_form')) + opt('text/plain', cu.entryType, T('cuEntry_text')) + '</select></div></div>' +
      '<div class="ai-field"><label for="aiCuCode">' + esc(T('cuCode')) + '</label><textarea id="aiCuCode" class="mono u-minh-240" spellcheck="false">' + esc(cu.code) + '</textarea><div class="ai-help">' + esc(T('cuCodeHelp')) + '</div></div>' +
      '<div class="ai-field"><label for="aiCuPath">' + esc(T('cuPath')) + '</label><input type="text" id="aiCuPath" value="' + esc(cu.responsePath) + '" spellcheck="false" autocomplete="off"><div class="ai-help">' + esc(T('cuPathHelp')) + '</div></div>' +
      '<label class="ai-switch"><span>' + esc(T('cuSimple')) + ' <a href="../docs/help/ai.html#otros" target="_blank" rel="noopener" class="ai-help-q" title="' + esc(T('cuSimpleMore')) + '" aria-label="' + esc(T('cuSimpleMore')) + '">?</a></span><input type="checkbox" id="aiCuSimple"' + (cu.simple ? ' checked' : '') + '></label>' +
      '<div class="ai-help">' + esc(T('cuSimpleHelp')) + '</div>' +
      '<div class="ai-field"><button type="button" class="secondary-btn" id="aiCuTest">' + esc(T('cuTest')) + '</button><pre class="ai-cu-out" id="aiCuOut" hidden></pre></div>'
    ) : '';
    const hint = cur && st.keys[cur.id] ? st.keys[cur.id].hint : '';
    const hasKey = !!(cur && st.keys[cur.id]);
    const types = ['openai', 'anthropic', 'gemini'].map((t) => '<option value="' + t + '"' + (v.type === t ? ' selected' : '') + '>' + esc(T('sType' + t[0].toUpperCase() + t.slice(1))) + '</option>').join('');
    const catalog = (cur && cur.openRouterCatalog) || v.openRouterCatalog || 'free';
    let orBlock = '';
    if (isOR) {
      orBlock =
        '<div class="ai-field" id="aiOrBlock">' +
        '<div class="ai-help">' + esc(T('sOrFreeHint')) + '</div>' +
        (hasKey
          ? ('<div class="lb">' + esc(T('sOrCatalog')) + '</div>' +
             '<div class="ai-or-catalog">' +
             '<label><input type="radio" name="aiOrCat" value="free"' + (catalog !== 'all' ? ' checked' : '') + '> ' + esc(T('sOrCatalogFree')) + '</label>' +
             '<label><input type="radio" name="aiOrCat" value="all"' + (catalog === 'all' ? ' checked' : '') + '> ' + esc(T('sOrCatalogAll')) + '</label>' +
             '</div>' +
             '<div id="aiOrStatus" class="ai-help"></div>' +
             '<div class="ai-or-models" id="aiOrModels"></div>' +
             '<input type="hidden" id="aiPvDef" value="' + esc(v.defaultModel || 'openrouter/free') + '">' +
             '<textarea id="aiPvModels" class="mono" hidden>' + esc((v.models || OR_FREE_MODELS).join('\n')) + '</textarea>')
          : ('<div class="ai-help">' + esc(T('sOrNeedKey')) + '</div>' +
             '<input type="hidden" id="aiPvDef" value="' + esc(v.defaultModel || 'openrouter/free') + '">' +
             '<textarea id="aiPvModels" class="mono" hidden>' + esc(OR_FREE_MODELS.join('\n')) + '</textarea>')) +
        '</div>';
    }
    const modelsBlock = isOR ? orBlock : (
      '<div class="ai-field"><label for="aiPvModels">' + esc(T('sModels')) + '</label><textarea id="aiPvModels" class="mono u-minh-90" spellcheck="false">' + esc((v.models || []).join('\n')) + '</textarea><div class="ai-help">' + esc(T('sModelsHelp')) + '</div></div>' +
      '<div class="ai-field"><label for="aiPvDef">' + esc(T('sDefaultModel')) + '</label><input type="text" id="aiPvDef" value="' + esc(v.defaultModel || '') + '" spellcheck="false" autocomplete="off"></div>'
    );
    const h = K.dialog({
      title: cur ? T('sEditProvider') : T('sNewProvider'), wide: true,
      body:
        '<div class="ai-row"><div class="ai-field grow"><label for="aiPvName">' + esc(T('sName')) + '</label><input type="text" id="aiPvName" maxlength="60" value="' + esc(v.name) + '"></div>' +
        (isCustom ? customHead : (
        '<div class="ai-field grow"><label for="aiPvType">' + esc(T('sType')) + '</label><select id="aiPvType"' + (isOR ? ' disabled' : '') + '>' + types + '</select></div></div>' +
        '<div class="ai-field"><label for="aiPvBase">' + esc(T('sBaseUrl')) + '</label><input type="url" id="aiPvBase" value="' + esc(v.baseUrl) + '" placeholder="https://api.example.com/v1" spellcheck="false" autocomplete="off"' + (isOR ? ' readonly' : '') + '><div class="ai-help">' + esc(T('sBaseHelp')) + '</div></div>'
        )) +
        '<div class="ai-field"><label for="aiPvKey">' + esc(T('sApiKey')) + '</label><input type="password" id="aiPvKey" autocomplete="new-password" spellcheck="false" placeholder="' + esc(hint ? T('sKeyKeep', '····' + hint) : 'sk-…') + '">' +
        '<div class="ai-help">' + esc(T('sKeyHelp')) + (preset.keyUrl ? ' <a href="' + esc(preset.keyUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(T('sKeyGet')) + '</a>' : '') + '</div></div>' +
        modelsBlock + customTail +
        '<div class="ai-status" id="aiPvStatus" hidden></div>',
      actions: []
    });
    const q = (id) => h.body.querySelector('#' + id);
    const status = (cls, msg) => { const e = q('aiPvStatus'); e.hidden = !msg; e.className = 'ai-status ' + (cls || ''); e.textContent = msg || ''; };

    function paintOrModels(list, selected) {
      const box = q('aiOrModels');
      if (!box) return;
      const rows = list || [];
      if (!rows.length) {
        box.innerHTML = '<div class="ai-help">' + esc(T('sOrEmpty')) + '</div>';
        return;
      }
      box.innerHTML = rows.map((m) => {
        const id = typeof m === 'string' ? m : m.id;
        const name = typeof m === 'string' ? modelLabel(m) : (m.name || modelLabel(m.id));
        const active = id === selected ? ' active' : '';
        return '<button type="button" data-mid="' + esc(id) + '" class="' + active + '"><span>' + esc(name) + '</span><span class="mid">' + esc(id) + '</span></button>';
      }).join('');
      box.querySelectorAll('button[data-mid]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-mid');
          q('aiPvDef').value = id;
          box.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
          const ta = q('aiPvModels');
          if (ta && catalogMode() === 'free') ta.value = OR_FREE_MODELS.join('\n');
        });
      });
      if (selected && rows.every((m) => (typeof m === 'string' ? m : m.id) !== selected)) {
        const stEl = q('aiOrStatus');
        if (stEl) stEl.textContent = T('sOrUnavailable', selected);
      }
    }
    function catalogMode() {
      const r = h.body.querySelector('input[name="aiOrCat"]:checked');
      return r ? r.value : 'free';
    }
    async function loadOrCatalog(mode, keepSel) {
      const stEl = q('aiOrStatus');
      const sel = keepSel || (q('aiPvDef') && q('aiPvDef').value) || 'openrouter/free';
      if (mode !== 'all') {
        if (stEl) stEl.textContent = '';
        q('aiPvModels').value = OR_FREE_MODELS.join('\n');
        if (OR_FREE_MODELS.indexOf(sel) < 0) q('aiPvDef').value = 'openrouter/free';
        paintOrModels(OR_FREE_MODELS.map((id) => ({ id: id, name: modelLabel(id) })), q('aiPvDef').value);
        return;
      }
      if (stEl) stEl.textContent = T('sOrLoading');
      try {
        let rows = null;
        if (orModelCache.list && (Date.now() - orModelCache.ts) < 300000) rows = orModelCache.list;
        else {
          if (!cur || !K.hasKey(cur.id)) throw new Error(T('sKeyNone'));
          const d = await K.apiGet('ai/models', { provider: cur.id });
          rows = d.models || [];
          orModelCache.list = rows;
          orModelCache.ts = Date.now();
        }
        if (!rows.length) throw new Error(T('sOrEmpty'));
        q('aiPvModels').value = rows.map((m) => m.id).join('\n');
        if (stEl) stEl.textContent = '';
        paintOrModels(rows, sel);
      } catch (e) {
        if (stEl) stEl.textContent = T('sOrLoadFail', e.message || String(e));
        paintOrModels([], sel);
      }
    }
    if (isOR && hasKey) {
      loadOrCatalog(catalog, v.defaultModel);
      h.body.querySelectorAll('input[name="aiOrCat"]').forEach((r) => {
        r.addEventListener('change', () => loadOrCatalog(catalogMode(), q('aiPvDef').value));
      });
    }

    if (isCustom) {
      const readCustom = () => ({ url: q('aiCuUrl').value.trim(), method: q('aiCuMethod').value, entryType: q('aiCuEntry').value, code: q('aiCuCode').value, responsePath: q('aiCuPath').value.trim(), simple: q('aiCuSimple').checked });
      q('aiCuUrl').addEventListener('input', () => { try { q('aiPvBase').value = new URL(q('aiCuUrl').value.trim().replace(/\{\{[^}]*\}\}/g, 'x')).origin; } catch (_) { /* noop */ } });
      q('aiCuUrl').dispatchEvent(new Event('input'));
      q('aiCuTest').addEventListener('click', async () => {
        const out = q('aiCuOut'); const btn = q('aiCuTest');
        out.hidden = false; out.textContent = T('sTesting'); btn.disabled = true;
        try {
          const first = ((q('aiPvDef') && q('aiPvDef').value.trim()) || (q('aiPvModels').value.split(/\r?\n/)[0] || '').trim());
          const r = await K.apiPost('ai/custom-test', { providerId: cur ? cur.id : '', key: q('aiPvKey').value.trim(), model: first, custom: readCustom() });
          out.textContent = (r.ok ? '✔ ' + T('cuTestOk') + '\n' + (r.text || '') : '✖ ' + (r.error || '')) + '\n\n— HTTP ' + (r.status || '?') + ' —\n' + (r.raw || '');
        } catch (e) { out.textContent = '✖ ' + (e.message || T('errGeneric')); }
        btn.disabled = false;
      });
    }
    q('aiPvType').addEventListener('change', () => {
      const t = q('aiPvType').value;
      const defBase = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta' }[t];
      const b = q('aiPvBase');
      if (!b.value.trim() || PRESETS.some((pp) => pp.base === b.value.trim())) b.value = defBase;
    });

    async function persist(test) {
      const name = q('aiPvName').value.trim();
      if (!name) { K.toast(T('sNameReq'), 'error'); return false; }
      let models = (q('aiPvModels').value || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
      let def = (q('aiPvDef') && q('aiPvDef').value.trim()) || models[0] || '';
      let orCat = '';
      if (isOR) {
        orCat = hasKey ? catalogMode() : 'free';
        if (orCat !== 'all') {
          models = OR_FREE_MODELS.slice();
          if (OR_FREE_MODELS.indexOf(def) < 0) def = 'openrouter/free';
        }
      }
      const prov = ({
        id: cur ? cur.id : K.rid('p'), name: name, type: q('aiPvType').value, preset: preset.id,
        baseUrl: q('aiPvBase').value.trim(), models: models, defaultModel: def,
        openRouterCatalog: orCat
      } as Record<string, any>);
      if (isCustom) {
        prov.custom = { url: q('aiCuUrl').value.trim(), method: q('aiCuMethod').value, entryType: q('aiCuEntry').value, code: q('aiCuCode').value, responsePath: q('aiCuPath').value.trim(), simple: q('aiCuSimple').checked };
        if (!prov.models.length) { prov.models = ['default']; prov.defaultModel = prov.defaultModel || 'default'; }
      }
      const old = st.settings.providers.slice();
      const oldActive = st.settings.active;
      st.settings.providers = cur ? old.map((pp) => (pp.id === prov.id ? prov : pp)) : old.concat(prov);
      if (!st.settings.active.providerId) st.settings.active = { providerId: prov.id, model: prov.defaultModel };
      try { await saveSettings(); } catch (e) { st.settings.providers = old; st.settings.active = oldActive; throw e; }
      cur = K.provById(prov.id) || prov;
      const key = q('aiPvKey').value.trim();
      if (key) {
        const r = await K.apiPost('ai/key', { providerId: cur.id, key: key });
        st.keys[cur.id] = { hint: r.hint || '' };
        q('aiPvKey').value = ''; q('aiPvKey').placeholder = T('sKeyKeep', '····' + (r.hint || ''));
      }
      const c = st.chat;
      if (c && (!K.provById(c.providerId) || !c.model)) { c.providerId = cur.id; c.model = cur.defaultModel || (cur.models && cur.models[0]) || ''; }
      K.renderAll();
      if (!test) { K.toast(T('sSaved')); return true; }
      if (!K.hasKey(cur.id)) { status('err', T('sTestFail', T('sKeyNone'))); return false; }
      status('', T('sTesting'));
      try {
        const n = await refreshModels(cur.id);
        const np = K.provById(cur.id);
        if (q('aiPvModels')) q('aiPvModels').value = (np.models || []).join('\n');
        if (q('aiPvDef')) q('aiPvDef').value = np.defaultModel || '';
        if (isOR && q('aiOrModels')) {
          const mode = np.openRouterCatalog === 'all' ? 'all' : 'free';
          const radio = h.body.querySelector('input[name="aiOrCat"][value="' + mode + '"]');
          if (radio) radio.checked = true;
          await loadOrCatalog(mode, np.defaultModel);
        }
        status('ok', T('sTestOk', n));
        K.renderAll();
      } catch (e) { status('err', T('sTestFail', e.message)); }
      return false;
    }

    const actions: any[] = [{ label: T('cancel'), cls: 'secondary-btn' }];
    if (cur) {
      actions.push({ label: T('del'), cls: 'danger-btn', onClick: async () => { if (!await removeProvider(cur.id)) return false; } });
      if (hint) {
        actions.push({
          label: T('sKeyRemove'), cls: 'secondary-btn', onClick: async () => {
            await K.apiPost('ai/key', { providerId: cur.id, key: '' }); delete st.keys[cur.id]; K.toast(T('sKeyRemoved')); K.renderAll();
          }
        });
      }
    }
    actions.push({ label: T('sSaveTest'), cls: 'secondary-btn', onClick: () => persist(true) });
    actions.push({ label: T('save'), cls: 'primary-btn', onClick: () => persist(false) });
    h.setActions(actions);
    return h;
  }

  async function removeProvider(id) {
    const p = K.provById(id);
    if (!p || !await K.confirmDlg(T('sDeleteProviderQ', p.name), { danger: true, ok: T('del') })) return false;
    const old = st.settings.providers.slice();
    st.settings.providers = old.filter((x) => x.id !== id);
    if (st.settings.active.providerId === id) { const n = st.settings.providers[0]; st.settings.active = { providerId: n ? n.id : '', model: n ? (n.defaultModel || '') : '' }; }
    try { await saveSettings(); } catch (e) { st.settings.providers = old; throw e; }
    const c = st.chat;
    if (c && c.providerId === id) { const n = st.settings.providers[0]; c.providerId = n ? n.id : ''; c.model = n ? (n.defaultModel || (n.models && n.models[0]) || '') : ''; }
    K.renderAll();
    return true;
  }

  /* ---------- personas ---------- */
  function personaDialog(p) {
    const h = K.dialog({
      title: p ? T('sEditPersona') : T('sAddPersona'), wide: true,
      body: '<div class="ai-field"><label for="aiPsName">' + esc(T('sName')) + '</label><input type="text" id="aiPsName" maxlength="60" value="' + esc(p ? p.name : '') + '"></div>' +
        '<div class="ai-field"><label for="aiPsPrompt">' + esc(T('sPersonaPrompt')) + '</label><textarea id="aiPsPrompt" class="u-minh-200" maxlength="8000">' + esc(p ? p.prompt : '') + '</textarea></div>',
      actions: [{ label: T('cancel'), cls: 'secondary-btn' }, {
        label: T('save'), cls: 'primary-btn', value: true, onClick: async (hh) => {
          const name = hh.body.querySelector('#aiPsName').value.trim();
          if (!name) { K.toast(T('sNameReq'), 'error'); return false; }
          const prompt = hh.body.querySelector('#aiPsPrompt').value.trim();
          const list = st.settings.personas.slice();
          if (p) { const i = list.findIndex((x) => x.id === p.id); list[i] = { id: p.id, name: name, prompt: prompt }; } else list.push({ id: K.rid('ps'), name: name, prompt: prompt });
          st.settings.personas = list;
          await saveSettings();
        }
      }]
    });
    return h.closed;
  }


  function parseInsightsJson(text) {
    let s = String(text || '').trim();
    if (!s) return [];
    // Quitar fences markdown si el modelo las añade
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
    let data;
    try { data = JSON.parse(s); } catch (e) { throw new Error(T('sInsightsJsonBad')); }
    const arr = Array.isArray(data) ? data : (Array.isArray(data.suggestions) ? data.suggestions : (Array.isArray(data.items) ? data.items : []));
    return arr.filter((x) => x && typeof x === 'object').slice(0, 20).map((x) => ({
      type: String(x.type || '').slice(0, 40),
      title: String(x.title || x.type || '').slice(0, 120),
      detail: String(x.detail || x.reason || '').slice(0, 300),
      payload: x.payload && typeof x.payload === 'object' ? x.payload : x
    }));
  }

  async function runPanelInsights() {
    const r = await K.apiPost('ai/insights', { debug: true });
    if (r && r.error) throw new Error(r.error);
    // Panel de depuración (prompt + respuesta)
    try {
      let dbg = document.getElementById('aiInsightsDebug');
      if (!dbg) {
        dbg = document.createElement('details');
        dbg.id = 'aiInsightsDebug';
        dbg.style.marginTop = '12px';
        const box = document.getElementById('aiInsightsList');
        if (box && box.parentNode) box.parentNode.appendChild(dbg);
      }
      const d = r.debug || {};
      dbg.innerHTML = '<summary class="u-pointer">' + esc(T('sDebug')) + '</summary>'
        + '<pre class="mono ai-debug-pre">'
        + esc('--- SYSTEM ---\n' + (d.system || '') + '\n\n--- USER (snapshot) ---\n' + (d.user || '').slice(0, 8000)
        + '\n\n--- RAW RESPONSE ---\n' + (d.raw || r.text || '')
        + '\n\n--- missingFromShortcuts ---\n' + JSON.stringify(d.missingFromShortcuts || [], null, 2))
        + '</pre>';
    } catch (_) {}
    // El servidor ya valida y guarda las sugerencias; aquí solo se cuentan
    return Array.isArray(r.items) ? r.items : [];
  }

  async function applyInsight(it) {
    const type = (it.type || '').toLowerCase();
    const p = it.payload || it;
    if (!window.LPApp || typeof window.LPApp.applyInsight !== 'function') {
      throw new Error('Panel bridge unavailable');
    }
    await window.LPApp.applyInsight(type, p);
  }

  /* ---------- diálogo de ajustes ---------- */
  function openSettings(tab) {
    let active = tab || 'providers';
    const tabs = [['providers', 'sTabProviders'], ['params', 'sTabParams'], ['personas', 'sTabPersonas'], ['data', 'sTabData']];
    const h = K.dialog({ title: T('settings'), wide: true, tabs: true, body: '<div id="aiSetBody" class="u-col-12"></div>', actions: [{ label: T('close'), cls: 'secondary-btn' }] });
    const tabsEl = h.el.querySelector('.ai-tabs');
    const box = h.body.querySelector('#aiSetBody');

    function drawTabs() {
      tabsEl.innerHTML = tabs.map((t) => '<button type="button" data-tab="' + t[0] + '" class="' + (active === t[0] ? 'active' : '') + '">' + esc(T(t[1])) + '</button>').join('');
    }
    const providersHtml = () => {
      const cards = st.settings.providers.map((p) => {
        const k = st.keys[p.id];
        const simple = p.preset === 'openrouter' ? '<span class="ai-badge simple">' + esc(T('sSimple')) + '</span>' : '';
        return '<div class="ai-card"><div class="grow"><b>' + esc(p.name) + simple + '<span class="ai-badge">' + esc(p.type) + '</span>' + (k ? '<span class="ai-badge ok">' + esc(T('sKeySaved', k.hint)) + '</span>' : '<span class="ai-badge warn">' + esc(T('sKeyNone')) + '</span>') + '</b>' +
          '<small>' + esc(p.baseUrl) + ' · ' + esc(T('sModelsCount', (p.models || []).length)) + (p.defaultModel ? ' · ' + esc(modelLabel(p.defaultModel)) : '') + '</small></div>' +
          '<button type="button" class="secondary-btn" data-edit="' + esc(p.id) + '">' + ic('edit') + ' ' + esc(T('edit')) + '</button></div>';
      }).join('');
      const ui = (PRESETS as any).forUi();
      const btn = (p) => '<button type="button" data-preset="' + esc(p.id) + '">' + esc(p.name) + (p.simple ? ' <span class="ai-badge simple">' + esc(T('sSimple')) + '</span>' : '') + '</button>';
      const paid = ui.filter((p) => p.group === 'paid').map(btn).join('');
      const free = ui.filter((p) => p.group === 'free').map(btn).join('');
      const helpProv = '../docs/help/ai.html#providers';
      return '<div class="ai-row ai-row-head ai-row-head-10">' +
        '<span class="ai-help u-m0">' + esc(T('sTabProviders')) + '</span>' +
        '<a href="' + helpProv + '" target="_blank" rel="noopener" class="icon-btn icon-btn-26 icon-btn-fs18" title="Help" aria-label="Help">' + ic('help') + '</a>' +
        '</div>' +
        (cards || '<div class="ai-help">' + esc(T('sNoProviders')) + '</div>') +
        '<div class="ai-field"><div class="lb">' + esc(T('sAddProvider')) + '</div>' +
        '<div class="ai-preset-group"><div class="ai-preset-group-title">' + esc(T('sPaidProviders')) + '</div><div class="ai-presets">' + paid + '</div></div>' +
        '<div class="ai-preset-group"><div class="ai-preset-group-title">' + esc(T('sFreeProviders')) + '</div><div class="ai-presets">' + free + '</div></div>' +
        '</div>';
    };
    const paramsHtml = () => {
      const p = st.settings.params; const s = st.settings;
      const sw = (id, label, on) => '<label class="ai-switch"><span>' + esc(label) + '</span><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '></label>';
      const t = p.temperature;
      return '<div class="ai-field"><div class="lb">' + esc(T('sTemp')) + '</div>' + sw('aiPrTempOn', T('sTempCustom'), t !== null && t !== undefined) +
        '<div class="ai-row"><input type="range" id="aiPrTemp" class="u-flex1" min="0" max="2" step="0.1" value="' + (t == null ? 1 : t) + '"' + (t == null ? ' disabled' : '') + '><b id="aiPrTempVal">' + (t == null ? '—' : t) + '</b></div></div>' +
        '<div class="ai-row"><div class="ai-field grow"><label for="aiPrMax">' + esc(T('sMaxTokens')) + '</label><input type="number" id="aiPrMax" min="1" max="200000" value="' + (p.maxTokens || '') + '" placeholder="auto"></div>' +
        '<div class="ai-field grow"><label for="aiPrCtx">' + esc(T('sCtx')) + '</label><input type="number" id="aiPrCtx" min="2" max="400" value="' + (p.contextMessages || '') + '" placeholder="∞"></div></div>' +
        sw('aiPrStream', T('sStreaming'), s.streaming !== false) + sw('aiPrEnter', T('sEnter'), s.enterToSend !== false) + sw('aiPrTitle', T('sAutoTitle'), s.autoTitle !== false) + sw('aiPrReason', T('sShowReasoning'), s.showReasoning !== false) + toolsHtml();
    };
    const toolsHtml = () => {
      const tl = Object.assign({ confirmJs: false, memoryRecall: true, progress: true, maxRounds: 30, maxToolCalls: 40, turnSeconds: 600 }, st.settings.tools || {});
      const sw = (id, label, on) => '<label class="ai-switch"><span>' + esc(label) + '</span><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '></label>';
      const num = (id, label, v, min, max) => '<div class="ai-field grow"><label for="' + id + '">' + esc(label) + '</label><input type="number" id="' + id + '" min="' + min + '" max="' + max + '" value="' + v + '"></div>';
      return '<div class="ai-field"><div class="lb">' + esc(T('sToolsTitle')) + '</div>' +
        sw('aiTlConfirm', T('sConfirmJs'), !!tl.confirmJs) + sw('aiTlRecall', T('sMemoryRecall'), tl.memoryRecall !== false) +
        '<label class="ai-switch"><span>' + esc(T('sProgress')) + ' <a href="../docs/help/ai.html#progress" target="_blank" rel="noopener" class="ai-help-q" title="' + esc(T('sProgressMore')) + '" aria-label="' + esc(T('sProgressMore')) + '">?</a></span><input type="checkbox" id="aiTlProgress"' + (tl.progress !== false ? ' checked' : '') + '></label>' +
        '<div class="ai-row">' + num('aiTlRounds', T('sMaxRounds'), tl.maxRounds, 2, 60) + num('aiTlCalls', T('sMaxCalls'), tl.maxToolCalls, 1, 100) + num('aiTlSecs', T('sTurnSecs'), tl.turnSeconds, 30, 1800) + '</div></div>' + searchHtml();
    };
    const searchHtml = () => {
      const sr = Object.assign({ provider: 'auto', searxUrl: '' }, st.settings.search || {});
      const hints = st.settings.searchKeys || {};
      const opt = (v, l) => '<option value="' + v + '"' + (sr.provider === v ? ' selected' : '') + '>' + esc(l) + '</option>';
      const keyed = sr.provider === 'brave' || sr.provider === 'tavily';
      return '<div class="ai-field"><div class="lb">' + esc(T('sSearchTitle')) + '</div>' +
        '<select id="aiSrProv">' + opt('auto', T('sSearchAuto')) + opt('brave', 'Brave Search API') + opt('tavily', 'Tavily') + opt('searxng', 'SearXNG') + '</select>' +
        (keyed ? '<input type="password" id="aiSrKey" autocomplete="off" placeholder="' + esc(hints[sr.provider] ? '•••• ' + hints[sr.provider] + ' — ' + T('sSearchKeyChange') : T('sSearchKey')) + '">' : '') +
        (sr.provider === 'searxng' ? '<input type="url" id="aiSrUrl" placeholder="https://searx.example.org" value="' + esc(sr.searxUrl || '') + '">' : '') +
        '</div>';
    };
    const personasHtml = () => {
      const list = st.settings.personas.map((p) => '<div class="ai-card"><div class="grow"><b>' + esc(p.name) + (st.settings.activePersona === p.id ? '<span class="ai-badge ok">' + esc(T('sDefaultPersona')) + '</span>' : '') + '</b><small>' + esc(p.prompt.replace(/\s+/g, ' ').slice(0, 90)) + '</small></div>' +
        '<button type="button" class="secondary-btn" data-psdef="' + esc(p.id) + '" title="' + esc(T('sSetDefault')) + '">' + ic('star') + '</button>' +
        '<button type="button" class="secondary-btn" data-psedit="' + esc(p.id) + '">' + ic('edit') + '</button>' +
        '<button type="button" class="danger-btn" data-psdel="' + esc(p.id) + '" aria-label="' + esc(T('del')) + '">' + ic('delete') + '</button></div>').join('');
      const tpls = ['General', 'Code', 'Write', 'Tutor', 'Trans'].map((k) => '<button type="button" data-tpl="' + k + '">' + esc(T('sTpl' + k)) + '</button>').join('');
      const helpUrl = '../docs/help/ai.html#personalities';
      return '<div class="ai-row ai-row-head ai-row-head-12">' +
        '<span class="ai-help u-m0">' + esc(T('sWhatIsPersona')) + '</span>' +
        '<a href="' + helpUrl + '" target="_blank" rel="noopener" class="icon-btn icon-btn-28 icon-btn-fs18" title="' + esc(T('sPersonaHelpLink')) + '" aria-label="' + esc(T('sPersonaHelpLink')) + '">' + ic('help') + '</a>' +
        '</div>' +
        (list || '') +
        '<div class="ai-row"><button type="button" class="primary-btn" data-psnew>' + ic('add') + ' ' + esc(T('sAddPersona')) + '</button></div>' +
        '<div class="ai-field"><div class="lb">' + esc(T('sTemplates')) + '</div><div class="ai-presets">' + tpls + '</div></div>';
    };
    const dataHtml = () => {
      return '<div class="ai-row"><button type="button" class="secondary-btn" data-data="export">' + ic('download') + ' ' + esc(T('sExport')) + '</button>' +
        '<button type="button" class="secondary-btn" data-data="import">' + ic('upload') + ' ' + esc(T('sImport')) + '</button><input type="file" id="aiImpFile" accept="application/json,.json" hidden></div>' +
        '<div class="ai-row"><button type="button" class="danger-btn" data-data="delchats">' + ic('delete_sweep') + ' ' + esc(T('sDelChats')) + '</button>' +
        '<button type="button" class="danger-btn" data-data="delkeys">' + ic('key_off') + ' ' + esc(T('sDelKeys')) + '</button></div>';
    };

    function draw() {
      drawTabs();
      box.innerHTML = active === 'providers' ? providersHtml() : active === 'params' ? paramsHtml() : active === 'personas' ? personasHtml() : dataHtml();
    }
    const autosave = (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => saveSettings().then(() => { K.renderAll(); K.toast(T('sAutoSaved')); }).catch((e) => K.toast(e.message, 'error')), 500); }; })();

    tabsEl.addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { active = b.dataset.tab; draw(); } });
    box.addEventListener('change', (e) => {
      const id = e.target.id;
      const p = st.settings.params; const s = st.settings;
      if (id === 'aiPrTempOn') { const r = box.querySelector('#aiPrTemp'); r.disabled = !e.target.checked; p.temperature = e.target.checked ? parseFloat(r.value) : null; box.querySelector('#aiPrTempVal').textContent = p.temperature == null ? '—' : p.temperature; autosave(); }
      else if (id === 'aiPrTemp') { p.temperature = parseFloat(e.target.value); box.querySelector('#aiPrTempVal').textContent = p.temperature; autosave(); }
      else if (id === 'aiPrMax') { const n = parseInt(e.target.value, 10); p.maxTokens = n > 0 ? Math.min(n, 200000) : null; autosave(); }
      else if (id === 'aiPrCtx') { const n = parseInt(e.target.value, 10); p.contextMessages = n >= 2 ? Math.min(n, 400) : null; autosave(); }
      else if (id === 'aiPrStream') { s.streaming = e.target.checked; autosave(); }
      else if (id === 'aiPrEnter') { s.enterToSend = e.target.checked; autosave(); }
      else if (id === 'aiPrTitle') { s.autoTitle = e.target.checked; autosave(); }
      else if (id === 'aiPrReason') { s.showReasoning = e.target.checked; autosave(); }
      else if (id === 'aiSrProv') { s.search = Object.assign({ provider: 'auto', searxUrl: '' }, s.search || {}, { provider: e.target.value }); autosave(); draw(); }
      else if (id === 'aiSrUrl') { s.search = Object.assign({ provider: 'auto', searxUrl: '' }, s.search || {}, { searxUrl: e.target.value.trim() }); autosave(); }
      else if (id === 'aiSrKey') {
        const prov = (s.search && s.search.provider) || 'auto';
        const key = e.target.value.trim();
        if (prov === 'brave' || prov === 'tavily') {
          K.apiPost('ai/searchkey', { provider: prov, key: key })
            .then((r) => { s.searchKeys = Object.assign({}, s.searchKeys || {}); if (r.hint) s.searchKeys[prov] = r.hint; else delete s.searchKeys[prov]; K.toast(T('sSearchKeySaved')); draw(); })
            .catch((err) => K.toast(err.message || T('errGeneric'), 'error'));
        }
      }
      else if (id.indexOf('aiTl') === 0) {
        s.tools = Object.assign({ confirmJs: false, memoryRecall: true, progress: true, maxRounds: 30, maxToolCalls: 40, turnSeconds: 600 }, s.tools || {});
        const n = (min, max, def) => { const v = parseInt(e.target.value, 10); return isNaN(v) ? def : Math.max(min, Math.min(max, v)); };
        if (id === 'aiTlConfirm') s.tools.confirmJs = e.target.checked;
        else if (id === 'aiTlRecall') s.tools.memoryRecall = e.target.checked;
        else if (id === 'aiTlProgress') s.tools.progress = e.target.checked;
        else if (id === 'aiTlRounds') s.tools.maxRounds = n(2, 60, 30);
        else if (id === 'aiTlCalls') s.tools.maxToolCalls = n(1, 100, 40);
        else if (id === 'aiTlSecs') s.tools.turnSeconds = n(30, 1800, 600);
        autosave();
      }
      else if (id === 'aiImpFile' && e.target.files[0]) {
        K.importChats(e.target.files[0]).then(() => K.renderSideList()).catch((er) => K.toast(er.message, 'error'));
        e.target.value = '';
      }
    });
    box.addEventListener('input', (e) => { if (e.target.id === 'aiPrTemp') box.querySelector('#aiPrTempVal').textContent = e.target.value; });
    box.addEventListener('click', async (e) => {
      const t = e.target;
      const b = t.closest('button');
      if (!b) return;
      try {
        if (b.dataset.edit) { const f = openProviderForm({ id: b.dataset.edit }); f.closed.then(draw); }
        else if (b.dataset.preset) { const f = openProviderForm(b.dataset.preset); f.closed.then(draw); }
        else if (b.dataset.psnew !== undefined) { await personaDialog(null); draw(); }
        else if (b.dataset.psedit) { await personaDialog(st.settings.personas.find((x) => x.id === b.dataset.psedit)); draw(); }
        else if (b.dataset.psdef) { st.settings.activePersona = st.settings.activePersona === b.dataset.psdef ? '' : b.dataset.psdef; await saveSettings(); draw(); }
        else if (b.dataset.psdel) {
          const p = st.settings.personas.find((x) => x.id === b.dataset.psdel);
          if (p && await K.confirmDlg(T('sPersonaDelQ', p.name), { danger: true, ok: T('del') })) { st.settings.personas = st.settings.personas.filter((x) => x.id !== p.id); if (st.settings.activePersona === p.id) st.settings.activePersona = ''; await saveSettings(); draw(); }
        } else if (b.dataset.tpl) {
          const k = b.dataset.tpl;
          st.settings.personas = st.settings.personas.concat({ id: K.rid('ps'), name: T('sTpl' + k), prompt: T('sTpl' + k + 'P') });
          await saveSettings(); draw();
        } else if (b.dataset.data === 'insights') {
          const btn = b;
          btn.disabled = true;
          const prev = btn.innerHTML;
          btn.textContent = T('sInsightsLoading');
          try {
            const items = await runPanelInsights();
            if (!items.length) { K.toast(T('sInsightsNone')); }
            else if (window.LPApp && typeof window.LPApp.openAiSuggestions === 'function') {
              h.close();                       // se cierra este diálogo y se abre la ventana de cambios sugeridos
              await window.LPApp.openAiSuggestions();
            } else { K.toast(T('sInsightsDone') + ' (' + items.length + ')'); }
          } catch (er) { K.toast(T('sInsightsFail', er.message || String(er)), 'error'); }
          finally { btn.disabled = false; try { btn.innerHTML = prev; } catch (_) {} }
        }
        else if (b.dataset.data === 'export') await K.exportAll();
        else if (b.dataset.data === 'import') box.querySelector('#aiImpFile').click();
        else if (b.dataset.data === 'delchats') {
          if (await K.confirmDlg(T('sDelChatsQ'), { danger: true, ok: T('del') })) { await K.apiPost('ai/wipe', { what: 'chats', confirm: 'DELETE' }); st.chats = []; K.newChat(true); K.toast(T('sDone')); }
        } else if (b.dataset.data === 'delkeys') {
          if (await K.confirmDlg(T('sDelKeysQ'), { danger: true, ok: T('del') })) { await K.apiPost('ai/wipe', { what: 'keys', confirm: 'DELETE' }); st.keys = {}; K.renderAll(); K.toast(T('sDone')); }
        }
      } catch (er) { K.toast(er.message || String(er), 'error'); }
    });
    draw();
    return h;
  }

  Object.assign(A._ext, { openSettings: openSettings, openProviderForm: openProviderForm, refreshModels: refreshModels, saveSettings: saveSettings });
  Object.defineProperty(A._ext, 'PRESETS', { get: () => (PRESETS as any).forUi(), enumerable: true });
})();
