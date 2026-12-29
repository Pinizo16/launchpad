/**
 * Launchpad — Noticias: barra en Inicio (#newsStrip) y pestaña (#view-news).
 * Se carga bajo demanda desde app.js (junto con css/home/news.css) y es una fábrica:
 *   window.LPNewsFactory(ctx) → { initStrip, stripOff, onShow, onHide, onLang, prefsChanged, openConfig }
 *
 * Seguridad: todo lo que viene de un feed (titular, descripción, medio, URL) se escribe con textContent o con
 * atributos DOM; nunca con innerHTML. Las URL pasan por safeHttpUrl. Los enlaces llevan rel="noopener noreferrer".
 * La CSP impide pedir feeds desde el navegador: todo pasa por api/index.php?path=news/…
 */
(function () {
  'use strict';

  window.LPNewsFactory = function (ctx) {
    const { api, dateLocale, escapeAttr, escapeHtml, favicon, hideModal, openNewsTab, safeHttpUrl, scheduleSave, showModal, state, t, toast } = ctx;

    const TOPICS = ['politica', 'economia', 'internacional', 'tecnologia', 'ciencia', 'deportes', 'cultura', 'salud', 'videojuegos', 'sociedad'];
    const DEF = {
      personalize: true, maxAgeHours: 24, topics: {}, lang: 'es', region: 'all', sourcesOff: [],
      showDescription: true, hideRead: false, density: 'comfortable', sort: 'foryou',
    };
    const STRIP_TTL = 120000;   // la barra no vuelve a pedir noticias antes de 2 min salvo orden expresa
    const TAB_TTL = 90000;
    const POLL_MS = 1500;
    const POLL_MAX_MS = 20000;

    const S = {
      strip: { items: [], sources: {}, status: 'idle', at: 0, seq: 0, error: '' },
      tab: { items: [], sources: {}, status: 'idle', at: 0, seq: 0, next: null, counts: {}, updatedAt: 0, topic: '', sort: '', loading: false, built: false, error: '', total: 0 },
      menu: null,
      menuBtn: null,
    };

    /* ------------------------------ utilidades ------------------------------ */

    const $ = (sel, root) => (root || document).querySelector(sel);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    function h(tag, props, ...kids) {
      const el = document.createElement(tag);
      if (props) {
        for (const k of Object.keys(props)) {
          const v = props[k];
          if (v == null || v === false) continue;
          if (k === 'class') el.className = v;
          else if (k === 'text') el.textContent = v;
          else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
          else el.setAttribute(k, v === true ? '' : String(v));
        }
      }
      for (const kid of kids.flat()) {
        if (kid == null || kid === false) continue;
        el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
      }
      return el;
    }
    const icon = (name) => h('span', { class: 'material-symbols-outlined', 'aria-hidden': 'true', text: name });

    function prefs() {
      const p = state.config && state.config.newsPrefs;
      const o = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
      const r = { ...DEF, ...o };
      if (!r.topics || typeof r.topics !== 'object' || Array.isArray(r.topics)) r.topics = {};
      if (!Array.isArray(r.sourcesOff)) r.sourcesOff = [];
      return r;
    }
    function setPrefs(patch) {
      const p = state.config && state.config.newsPrefs;
      const cur = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
      state.config.newsPrefs = { ...cur, ...patch };
      scheduleSave({ key: 'config', data: state.config });
    }
    // Tarjetas del widget del panel de Inicio (config.panel.newsCount, de 3 a 5)
    function panelCount() {
      const p = state.config && state.config.panel;
      return Math.max(3, Math.min(5, Number(p && !Array.isArray(p) ? p.newsCount : 0) || 3));
    }
    function setPanelCount(n) {
      const p = state.config && state.config.panel;
      state.config.panel = { ...(p && !Array.isArray(p) ? p : {}), newsCount: Math.max(3, Math.min(5, Number(n) || 3)) };
      scheduleSave({ key: 'config', data: state.config });
    }
    const compact = () => prefs().density === 'compact' || document.body.classList.contains('density-compact');

    function ago(ts) {
      const min = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 60000));
      if (min < 1) return t('news.ago.now');
      if (min < 60) return t('news.ago.min', min);
      const hr = Math.round(min / 60);
      if (hr < 24) return t('news.ago.h', hr);
      return t('news.ago.d', Math.round(hr / 24));
    }
    function isoDate(ts) {
      try { return new Date(Number(ts)).toISOString(); } catch (_) { return ''; }
    }

    // Marca de Launchpad en pequeño, solo para la zona de noticias (el loader a pantalla completa no se toca)
    function loaderNode(msg?) {
      const box = h('div', { class: 'news-loader', role: 'status', 'aria-live': 'polite' });
      const mark = h('span', { class: 'news-loader-mark', 'aria-hidden': 'true' });
      mark.innerHTML = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><path d="M18 38 L32 14 L46 38 H36 L32 30 L28 38 H18Z"/><circle cx="32" cy="44" r="3.5"/></svg>';
      box.append(mark, h('span', { text: msg || t('news.loading') }));
      return box;
    }
    function stateBox(text, hint, retry?) {
      const box = h('div', { class: 'news-empty' }, h('p', { class: 'news-empty-t', text }), hint ? h('p', { class: 'news-empty-h', text: hint }) : null);
      if (retry) box.append(h('button', { type: 'button', class: 'ghost-btn', onclick: retry, text: t('common.retry') }));
      return box;
    }

    /* ------------------------------ API ------------------------------ */

    async function fetchFeed(params) {
      const q = Object.keys(params).filter((k) => params[k] !== '' && params[k] != null).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
      const r = await fetch('api/index.php?path=' + encodeURIComponent('news/feed') + (q ? '&' + q : ''), { credentials: 'include' });
      const text = await r.text();
      let d;
      try { d = JSON.parse(text); } catch (_) { throw new Error(t('err.http') + r.status); }
      if (!r.ok) throw new Error(d.error || (t('err.http') + r.status));
      return d;
    }
    // Si el servidor está calculando el ranking del día, consulta cada 1,5 s (máx. ~20 s); pasado ese tiempo, feed general.
    async function loadFeed(params, isStale) {
      const t0 = Date.now();
      for (;;) {
        const d = await fetchFeed(params);
        if (d.status !== 'computing') return d;
        if (Date.now() - t0 > POLL_MAX_MS) return fetchFeed({ ...params, general: 1 });
        await sleep(POLL_MS);
        if (isStale && isStale()) return null;
      }
    }
    function post(body) {
      return api.post('news/feedback', body, { keepalive: true });
    }

    /* ------------------------------ tarjeta ------------------------------ */

    function eachItem(id, fn) {
      [S.strip, S.tab].forEach((L) => L.items.forEach((i) => { if (i.id === id) fn(i); }));
    }
    function markRead(id) {
      eachItem(id, (i) => { i.rd = 1; });
      document.querySelectorAll('.news-card[data-id="' + id + '"]').forEach((c) => {
        c.classList.add('is-read');
        if (prefs().hideRead) c.hidden = true;
      });
    }

    function openItem(item) {
      const url = safeHttpUrl(item.url);
      if (!url) return;
      post({ id: item.id, action: 'open' }).catch(() => {}); // keepalive: no se cancela aunque se navegue en la misma pestaña
      markRead(item.id);
      if ((state.config.openLinksIn || 'new') === 'same') window.location.href = url;
      else window.open(url, '_blank', 'noopener,noreferrer');
    }

    function buildCard(item, o) {
      const p = prefs();
      const url = safeHttpUrl(item.url);
      const src = (o.sources && o.sources[item.sourceId]) || {};
      const sameTab = (state.config.openLinksIn || 'new') === 'same';
      const fav = h('img', { class: 'news-fav', src: favicon(src.site || url || ''), alt: '', width: 16, height: 16, loading: 'lazy', referrerpolicy: 'no-referrer' });
      const title = h('a', { class: 'news-title', href: url || null, rel: 'noopener noreferrer', target: sameTab ? null : '_blank', text: item.title });
      const meta = h('div', { class: 'news-meta' },
        fav,
        h('span', { class: 'news-src', text: item.source }),
        h('span', { class: 'news-dot', 'aria-hidden': 'true', text: '·' }),
        h('time', { class: 'news-time', datetime: isoDate(item.ts), text: ago(item.ts) }),
        item.lk ? h('span', { class: 'news-liked material-symbols-outlined', role: 'img', 'aria-label': t('news.liked'), title: t('news.liked'), text: 'thumb_up' }) : null,
      );
      const btn = h('button', {
        type: 'button', class: 'news-menu-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        'aria-label': t('news.menu'), title: t('news.menu'),
      }, icon('more_vert'));
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(btn, item); });
      const card = h('article', {
        class: 'news-card' + (o.variant ? ' is-' + o.variant : '') + (item.rd ? ' is-read' : ''),
        'data-id': item.id, role: o.role || null,
      }, title, p.showDescription && item.desc ? h('p', { class: 'news-desc', text: item.desc }) : null, meta, btn);
      if (item.rd && p.hideRead) card.hidden = true;
      card.addEventListener('click', (e) => {
        if (e.target.closest('.news-menu-btn')) return;
        if (e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey) { // clic modificado: el navegador decide; solo se registra
          post({ id: item.id, action: 'open' }).catch(() => {});
          markRead(item.id);
          if (!e.target.closest('a')) openItem(item);
          return;
        }
        e.preventDefault();
        openItem(item);
      });
      return card;
    }

    /* ------------------------------ menú de tres puntos ------------------------------ */

    function closeMenu(focusBack) {
      const m = S.menu;
      if (!m) return;
      const b = S.menuBtn;
      m.remove();
      S.menu = null;
      S.menuBtn = null;
      if (b) {
        b.setAttribute('aria-expanded', 'false');
        if (focusBack && document.contains(b)) b.focus();
      }
      document.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('resize', onWinChange);
      window.removeEventListener('scroll', onWinChange, true);
    }
    function onDocDown(e) {
      if (S.menu && !S.menu.contains(e.target) && !(S.menuBtn && S.menuBtn.contains(e.target))) closeMenu(false);
    }
    function onWinChange() { closeMenu(false); }

    function toggleMenu(btn, item) {
      if (S.menu && S.menuBtn === btn) { closeMenu(true); return; }
      closeMenu(false);
      const p = prefs();
      const entries = [];
      if (p.personalize) {
        entries.push(item.lk
          ? { ic: 'thumb_up', label: t('news.unlike'), act: 'unlike' }
          : { ic: 'thumb_up', label: t('news.like'), act: 'like' });
      }
      entries.push({ ic: 'thumb_down', label: t('news.dislike'), act: 'dislike' });
      entries.push({ ic: 'block', label: t('news.ban', item.source), act: 'ban', danger: true });
      const menu = h('div', { class: 'news-menu', role: 'menu', 'aria-label': t('news.menu') });
      entries.forEach((e) => {
        const b = h('button', { type: 'button', role: 'menuitem', class: e.danger ? 'is-danger' : '' }, icon(e.ic), h('span', { text: e.label }));
        b.addEventListener('click', (ev) => { ev.stopPropagation(); closeMenu(true); doAction(item, e.act); });
        menu.append(b);
      });
      menu.addEventListener('keydown', (e) => {
        const items = [...menu.querySelectorAll('button')];
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
        else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
        else if (e.key === 'Tab') closeMenu(false);
      });
      document.body.append(menu);
      const r = btn.getBoundingClientRect();
      const mw = menu.offsetWidth;
      const mh = menu.offsetHeight;
      let left = Math.min(Math.max(8, r.right - mw), window.innerWidth - mw - 8);
      let top = r.bottom + 4;
      if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
      btn.setAttribute('aria-expanded', 'true');
      S.menu = menu;
      S.menuBtn = btn;
      document.addEventListener('mousedown', onDocDown, true);
      window.addEventListener('resize', onWinChange);
      window.addEventListener('scroll', onWinChange, true);
      const first = menu.querySelector('button');
      if (first) first.focus();
    }

    // Aviso con «Deshacer» (el toast de la app no admite acciones)
    function undoToast(msg, onUndo) {
      const c = document.getElementById('toastContainer');
      if (!c) return;
      const el = h('div', { class: 'toast success news-undo', role: 'status' }, h('span', { text: msg }));
      let timer = 0;
      const done = () => { clearTimeout(timer); el.remove(); };
      const b = h('button', { type: 'button', class: 'news-undo-btn', text: t('news.undo') });
      b.addEventListener('click', () => { done(); onUndo(); });
      el.append(b);
      c.append(el);
      timer = setTimeout(done, 7000);
    }

    function removeWhere(pred) {
      [S.strip, S.tab].forEach((L) => { L.items = L.items.filter((i) => !pred(i)); });
      renderStrip();
      if (S.tab.built) renderTabBody();
    }
    function reloadAll() {
      S.strip.at = 0;
      refreshStrip({ quiet: true });
      if (state.currentView === 'news') loadTab({ reset: true, quiet: true });
      else S.tab.at = 0;
    }

    function doAction(item, act) {
      const fail = (e) => { toast((e && e.message) || t('news.error'), 'error'); reloadAll(); };
      if (act === 'like' || act === 'unlike') {
        const on = act === 'like';
        eachItem(item.id, (i) => { if (on) i.lk = 1; else delete i.lk; });
        renderStrip();
        if (S.tab.built) renderTabBody();
        post({ id: item.id, action: act }).catch(fail);
      } else if (act === 'dislike') {
        removeWhere((i) => i.id === item.id);
        post({ id: item.id, action: 'dislike' }).then(() => { S.strip.at = 0; refreshStrip({ quiet: true }); }).catch(fail);
        undoToast(t('news.hiddenToast'), () => post({ id: item.id, action: 'undislike' }).then(reloadAll).catch(fail));
      } else if (act === 'ban') {
        removeWhere((i) => i.sourceId === item.sourceId);
        post({ id: item.id, sourceId: item.sourceId, action: 'ban' }).then(() => { S.strip.at = 0; refreshStrip({ quiet: true }); }).catch(fail);
        undoToast(t('news.bannedToast', item.source), () => post({ sourceId: item.sourceId, action: 'unban' }).then(reloadAll).catch(fail));
      }
    }

    /* ------------------------------ barra de Inicio ------------------------------ */

    function gearButton() {
      return h('button', { type: 'button', class: 'news-icon-btn', 'aria-label': t('news.settings'), title: t('news.settings'), onclick: () => openConfig() }, icon('settings'));
    }

    function renderStrip() {
      const el = document.getElementById('newsStrip');
      if (!el || el.hidden) return;
      const d = S.strip;
      el.className = 'news-strip is-panel' + (compact() ? ' is-compact' : '');
      const head = h('div', { class: 'news-strip-head' },
        h('h2', { class: 'news-strip-title', text: t('news.title') }),
        h('div', { class: 'news-strip-actions' }, gearButton()));
      let body;
      let foot = null;
      const visible = d.items.filter((i) => !(prefs().hideRead && i.rd));
      if (d.status === 'loading' && !d.items.length) body = loaderNode();
      else if (d.status === 'error' && !d.items.length) body = stateBox(t('news.error'), d.error, () => refreshStrip({ force: true }));
      else if (!visible.length) body = stateBox(t('news.empty'), t('news.emptyHint'));
      else {
        // Tarjetas apiladas (3 a 5) y un «Ver todas» debajo, como en el diseño del panel
        body = h('div', { class: 'news-strip-row', role: 'list' });
        visible.slice(0, panelCount()).forEach((i) => body.append(buildCard(i, { sources: d.sources, variant: 'strip', role: 'listitem' })));
        foot = h('div', { class: 'news-strip-foot' }, h('button', { type: 'button', class: 'news-all', onclick: () => openNewsTab(), text: t('news.seeAll') }));
      }
      el.replaceChildren(...[head, body, foot].filter(Boolean)); // un null se pintaría como el texto «null»
    }

    async function refreshStrip(o?) {
      o = o || {};
      const el = document.getElementById('newsStrip');
      if (!el || el.hidden) return;
      const d = S.strip;
      if (!o.force && d.status === 'ready' && Date.now() - d.at < STRIP_TTL) { renderStrip(); return; }
      const seq = ++d.seq;
      if (!o.quiet) { d.status = 'loading'; renderStrip(); }
      try {
        const res = await loadFeed({ surface: 'strip', refresh: o.force ? 1 : '' }, () => seq !== d.seq);
        if (!res || seq !== d.seq) return;
        if (res.status === 'off') { el.hidden = true; return; }
        d.items = res.items || [];
        d.sources = res.sources || {};
        d.status = 'ready';
        d.at = Date.now();
      } catch (e) {
        if (seq !== d.seq) return;
        d.status = 'error';
        d.error = e && e.message ? e.message : '';
      }
      renderStrip();
    }

    function initStrip() {
      const el = document.getElementById('newsStrip');
      if (!el) return;
      el.hidden = false;
      renderStrip();
      refreshStrip();
    }
    function stripOff() {
      const el = document.getElementById('newsStrip');
      S.strip.seq++;
      S.strip.at = 0;
      S.strip.status = 'idle';
      S.strip.items = [];
      if (el) { el.hidden = true; el.replaceChildren(); }
    }

    /* ------------------------------ pestaña ------------------------------ */

    function buildTabShell() {
      const root = document.getElementById('view-news');
      if (!root || S.tab.built) return;
      S.tab.built = true;
      S.tab.sort = S.tab.sort || prefs().sort;
      root.replaceChildren(h('div', { class: 'news-view' },
        h('div', { class: 'news-head', id: 'newsHead' }),
        h('div', { class: 'news-chips', id: 'newsChips', role: 'group', 'aria-label': t('news.topics') }),
        h('div', { id: 'newsBody' }),
        h('div', { class: 'news-foot', id: 'newsFoot' })));
      renderTabHead();
      renderTabBody();
    }

    function renderTabHead() {
      const head = document.getElementById('newsHead');
      if (!head) return;
      const d = S.tab;
      const seg = h('div', { class: 'news-seg', role: 'group', 'aria-label': t('news.sort') });
      [['foryou', t('news.forYou')], ['recent', t('news.recent')]].forEach(([k, label]) => {
        seg.append(h('button', {
          type: 'button', class: d.sort === k ? 'is-on' : '', 'aria-pressed': d.sort === k ? 'true' : 'false', text: label,
          onclick: () => { if (d.sort !== k) { d.sort = k; renderTabHead(); loadTab({ reset: true }); } },
        }));
      });
      const refresh = h('button', { type: 'button', class: 'news-icon-btn' + (d.loading ? ' is-spin' : ''), 'aria-label': t('news.refresh'), title: t('news.refresh'), onclick: () => loadTab({ reset: true, refresh: true }) }, icon('refresh'));
      head.replaceChildren(
        h('h1', { class: 'news-h1' }, t('news.title'), ' ',
          h('a', { href: '../docs/help/news.html', target: '_blank', rel: 'noopener', class: 'icon-btn icon-btn-28', title: t('common.help'), 'aria-label': t('common.help') }, icon('help'))),
        h('div', { class: 'news-head-actions' }, seg, refresh, gearButton()));
    }

    function renderChips() {
      const box = document.getElementById('newsChips');
      if (!box) return;
      const d = S.tab;
      const chip = (key, label, n) => h('button', {
        type: 'button', class: 'news-chip' + (d.topic === key ? ' is-on' : ''), 'aria-pressed': d.topic === key ? 'true' : 'false',
        onclick: () => { if (d.topic !== key) { d.topic = key; renderChips(); loadTab({ reset: true }); } },
      }, label, n ? h('span', { class: 'news-chip-n', text: String(n) }) : null);
      const total = Object.keys(d.counts || {}).reduce((a, k) => a + (d.counts[k] || 0), 0);
      const list = [chip('', t('news.all'), total)];
      TOPICS.forEach((tp) => {
        const n = (d.counts || {})[tp] || 0;
        if (n > 0 || d.topic === tp) list.push(chip(tp, t('news.topic.' + tp), n));
      });
      box.replaceChildren(...list);
    }

    function renderTabBody() {
      const body = document.getElementById('newsBody');
      const foot = document.getElementById('newsFoot');
      if (!body || !foot) return;
      const d = S.tab;
      renderChips();
      const view = document.getElementById('view-news');
      if (view) view.classList.toggle('is-compact', compact());
      const items = d.items.filter((i) => !(prefs().hideRead && i.rd));
      if (d.status === 'loading' && !d.items.length) { body.replaceChildren(loaderNode()); foot.replaceChildren(); return; }
      if (d.status === 'error' && !d.items.length) { body.replaceChildren(stateBox(t('news.error'), d.error, () => loadTab({ reset: true }))); foot.replaceChildren(); return; }
      if (!items.length) { body.replaceChildren(stateBox(t('news.empty'), t('news.emptyHint'), () => loadTab({ reset: true, refresh: true }))); foot.replaceChildren(); return; }
      const frag = [];
      frag.push(buildCard(items[0], { sources: d.sources, variant: 'feature' }));
      if (items.length > 1) {
        const grid = h('div', { class: 'news-grid', role: 'list' });
        items.slice(1).forEach((i) => grid.append(buildCard(i, { sources: d.sources, variant: 'regular', role: 'listitem' })));
        frag.push(grid);
      }
      body.replaceChildren(...frag);
      const more = d.next != null
        ? h('button', { type: 'button', class: 'ghost-btn news-more', onclick: () => loadTab({ reset: false }), disabled: d.loading ? 'disabled' : null, text: t('news.loadMore') })
        : null;
      foot.replaceChildren(...[more, d.updatedAt ? h('p', { class: 'news-updated', text: t('news.updated', ago(d.updatedAt)) }) : null].filter(Boolean));
    }

    async function loadTab(o) {
      o = o || {};
      buildTabShell();
      const d = S.tab;
      const seq = ++d.seq;
      const reset = o.reset !== false;
      if (reset && !o.quiet) { d.items = []; d.next = null; d.status = 'loading'; }
      d.loading = true;
      renderTabHead();
      renderTabBody();
      try {
        const res = await loadFeed({ surface: 'tab', limit: 30, cursor: reset ? 0 : d.next, topic: d.topic, sort: d.sort, refresh: o.refresh ? 1 : '' }, () => seq !== d.seq);
        if (!res || seq !== d.seq) return;
        d.items = reset ? (res.items || []) : d.items.concat(res.items || []);
        d.sources = { ...(reset ? {} : d.sources), ...(res.sources || {}) };
        d.next = res.next == null ? null : res.next;
        d.counts = res.topicCounts || {};
        d.updatedAt = res.updatedAt || 0;
        d.total = res.total || 0;
        d.status = 'ready';
        d.at = Date.now();
      } catch (e) {
        if (seq !== d.seq) return;
        d.status = 'error';
        d.error = e && e.message ? e.message : '';
        if (!d.items.length) d.items = [];
        else toast(d.error || t('news.error'), 'error');
      }
      d.loading = false;
      renderTabHead();
      renderTabBody();
    }

    function onShow() {
      buildTabShell();
      const d = S.tab;
      if (d.status !== 'ready' || Date.now() - d.at > TAB_TTL) loadTab({ reset: true, quiet: d.status === 'ready' });
      else { renderTabHead(); renderTabBody(); }
    }
    function onHide() { closeMenu(false); }

    function onLang() {
      closeMenu(false);
      renderStrip();
      if (S.tab.built) {
        const root = document.getElementById('view-news');
        S.tab.built = false;
        if (root) root.replaceChildren();
        if (state.currentView === 'news') { buildTabShell(); }
      }
    }

    function prefsChanged() {
      S.strip.at = 0;
      S.tab.at = 0;
      renderStrip();
      if (S.tab.built && state.currentView === 'news') loadTab({ reset: true, quiet: true });
    }

    /* ------------------------------ configuración (modal) ------------------------------ */

    async function openConfig() {
      closeMenu(false);
      let cat = { sources: [], banned: [] };
      try { cat = await api.get('news/sources'); } catch (e) { toast((e && e.message) || t('news.error'), 'error'); return; }
      const p = prefs();
      const banned = new Set(cat.banned || []);
      const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${escapeAttr(String(v))}" ${String(cur) === String(v) ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select>`;
      const chk = (id, on) => `<input type="checkbox" id="${id}" ${on ? 'checked' : ''} />`;
      const modes = [['more', t('news.cfg.more')], ['normal', t('news.cfg.normal')], ['less', t('news.cfg.less')], ['hide', t('news.cfg.hide')]];
      const topicRows = TOPICS.map((tp) => `<label class="settings-row">${escapeHtml(t('news.topic.' + tp))}${sel('ncT_' + tp, modes, p.topics[tp] || 'normal')}</label>`).join('');
      const srcRows = (cat.sources || []).map((s) => `<label class="settings-row news-cfg-src"><span>${escapeHtml(s.name)} <span class="muted">${escapeHtml(s.lang.toUpperCase())}</span></span><input type="checkbox" data-nc-src="${escapeAttr(s.id)}" ${p.sourcesOff.indexOf(s.id) === -1 ? 'checked' : ''} /></label>`).join('');
      const names = {};
      (cat.sources || []).forEach((s) => { names[s.id] = s.name; });
      const body = `
        <div class="settings-panel news-cfg">
          <label class="settings-row">${escapeHtml(t('news.cfg.personalize'))}${chk('ncPers', p.personalize)}</label>
          <p class="muted u-m-0-0-8">${escapeHtml(t('settings.newsPersHint'))}</p>
          <label class="settings-row">${escapeHtml(t('news.cfg.maxAge'))}${sel('ncAge', [3, 6, 12, 24, 48].map((n) => [n, t('news.cfg.hours', n)]), p.maxAgeHours)}</label>
          <label class="settings-row">${escapeHtml(t('news.cfg.lang'))}${sel('ncLang', [['es', t('news.cfg.lang.es')], ['en', t('news.cfg.lang.en')], ['both', t('news.cfg.lang.both')]], p.lang)}</label>
          <label class="settings-row">${escapeHtml(t('news.cfg.region'))}${sel('ncRegion', [['all', t('news.cfg.region.all')], ['es', t('news.cfg.region.es')], ['intl', t('news.cfg.region.intl')]], p.region)}</label>
          <p class="muted u-m-8-0-4">${escapeHtml(t('news.topics'))}</p>
          ${topicRows}
          <p class="muted u-m-8-0-4">${escapeHtml(t('news.cfg.sources'))}</p>
          ${srcRows}
          <p class="muted u-m-8-0-4">${escapeHtml(t('news.cfg.blocked'))}</p>
          <div id="ncBlocked" class="news-cfg-blocked"></div>
          <p class="muted u-m-8-0-4">${escapeHtml(t('news.cfg.display'))}</p>
          <label class="settings-row">${escapeHtml(t('news.cfg.stripCount'))}${sel('ncCount', [3, 4, 5].map((n) => [n, String(n)]), panelCount())}</label>
          <label class="settings-row">${escapeHtml(t('news.cfg.showDesc'))}${chk('ncDesc', p.showDescription)}</label>
          <label class="settings-row">${escapeHtml(t('news.cfg.hideRead'))}${chk('ncHideRead', p.hideRead)}</label>
          <label class="settings-row">${escapeHtml(t('settings.density'))}${sel('ncDensity', [['comfortable', t('settings.comfortable')], ['compact', t('settings.compact')]], p.density)}</label>
          <label class="settings-row">${escapeHtml(t('news.cfg.sort'))}${sel('ncSort', [['foryou', t('news.forYou')], ['recent', t('news.recent')]], p.sort)}</label>
          <button type="button" class="ghost-btn" id="ncRefresh">${escapeHtml(t('news.cfg.refreshNow'))}</button>
          <button type="button" class="ghost-btn danger" id="ncReset">${escapeHtml(t('news.cfg.reset'))}</button>
        </div>`;
      showModal(t('news.cfg.title'), body, `<button type="button" class="ghost-btn" id="ncCancel">${escapeHtml(t('common.cancel'))}</button><button type="button" class="primary-btn" id="ncSave">${escapeHtml(t('common.save'))}</button>`);

      const blockedBox = document.getElementById('ncBlocked');
      const paintBlocked = () => {
        const ids = [...banned];
        if (!ids.length) { blockedBox.replaceChildren(h('p', { class: 'muted', text: t('news.cfg.noBlocked') })); return; }
        const rows = ids.map((id) => h('div', { class: 'settings-row news-cfg-banned' },
          h('span', { text: names[id] || id }),
          h('button', {
            type: 'button', class: 'ghost-btn', text: t('news.cfg.unblock'),
            onclick: async () => { try { await post({ sourceId: id, action: 'unban' }); banned.delete(id); paintBlocked(); reloadAll(); } catch (e) { toast((e && e.message) || t('news.error'), 'error'); } },
          })));
        rows.push(h('button', {
          type: 'button', class: 'ghost-btn', text: t('news.cfg.unblockAll'),
          onclick: async () => {
            try { for (const id of [...banned]) { await post({ sourceId: id, action: 'unban' }); banned.delete(id); } paintBlocked(); reloadAll(); } catch (e) { toast((e && e.message) || t('news.error'), 'error'); }
          },
        }));
        blockedBox.replaceChildren(...rows);
      };
      paintBlocked();

      document.getElementById('ncCancel').onclick = () => hideModal();
      document.getElementById('ncRefresh').onclick = () => { hideModal(); S.tab.at = 0; refreshStrip({ force: true }); if (state.currentView === 'news') loadTab({ reset: true, refresh: true }); };
      document.getElementById('ncReset').onclick = async () => {
        if (!confirm(t('news.cfg.resetConfirm'))) return;
        try { await api.post('news/reset', {}); toast(t('news.cfg.resetDone')); hideModal(); reloadAll(); } catch (e) { toast((e && e.message) || t('news.error'), 'error'); }
      };
      document.getElementById('ncSave').onclick = () => {
        const topics = {};
        TOPICS.forEach((tp) => { const v = (document.getElementById('ncT_' + tp) as HTMLInputElement).value; if (v !== 'normal') topics[tp] = v; });
        const off = [...document.querySelectorAll('[data-nc-src]')].filter((c) => !(c as HTMLInputElement).checked).map((c) => c.getAttribute('data-nc-src'));
        const sort = (document.getElementById('ncSort') as HTMLInputElement).value;
        setPrefs({
          personalize: (document.getElementById('ncPers') as HTMLInputElement).checked,
          maxAgeHours: Number((document.getElementById('ncAge') as HTMLInputElement).value),
          lang: (document.getElementById('ncLang') as HTMLInputElement).value,
          region: (document.getElementById('ncRegion') as HTMLInputElement).value,
          topics, sourcesOff: off,
          showDescription: (document.getElementById('ncDesc') as HTMLInputElement).checked,
          hideRead: (document.getElementById('ncHideRead') as HTMLInputElement).checked,
          density: (document.getElementById('ncDensity') as HTMLInputElement).value,
          sort,
        });
        setPanelCount((document.getElementById('ncCount') as HTMLInputElement).value);
        S.tab.sort = sort;
        hideModal();
        toast(t('settings.saved'));
        prefsChanged();
      };
    }

    return { initStrip, stripOff, onShow, onHide, onLang, prefsChanged, openConfig };
  };
})();
