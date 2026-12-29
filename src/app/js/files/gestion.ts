(() => {
  const view = document.getElementById('view-files');
  // Textos en inglés cuando la app está en ese idioma.
  const EN = {"Gestión": "Manage", "Archivos": "Files", "Mis archivos": "My files", "Recientes": "Recent", "Destacados": "Starred", "Compartidos": "Shared", "Papelera": "Trash", "Cancelar": "Cancel", "Aceptar": "OK", "Ordenando «": "Organising “", "»… ": "”… ", " de ": " of ", "Analizando carpetas…": "Analysing folders…", " carpetas movidas": " folders moved", "Las carpetas ya están ordenadas": "Folders are already organised", "Compartidas, sin mover": "Shared, not moved", "Con errores": "With errors", "Cerrar": "Close", "Launchpad": "Launchpad", "Chats de IA": "AI chats", "Imágenes": "Images", "Vídeos": "Videos", "Audio": "Audio", "Documentos y otros": "Documents and other", "en archivos": "in files", "A la papelera": "Move to trash", "¿Enviar «": "Move “", "» a la papelera?": "” to trash?", "Sesión caducada": "Session expired", " usados": " used", " · en pausa": " · paused", " · sin límite": " · unlimited", " libres": " free", "Sin acceso a sus archivos": "No access to its files", "Reconectar": "Reconnect", "Nombre": "Name", "Reservar GB": "Reserve GB", "No subir aquí": "Do not upload here", "Quitar": "Remove", "¿Quitar esta cuenta?": "Remove this account?", "Automático": "Automatic", "Nada por aquí": "Nothing here", "Almacenamiento": "Storage", "Por tipo": "By type", "Aún no hay archivos.": "No files yet.", "Cuentas de Drive": "Drive accounts", "Añadir cuenta de Drive": "Add Drive account", "Archivos más grandes": "Largest files", "Sin archivos": "No files", "Carpetas por cuenta": "Folders per account", "Compartido con enlace": "Shared by link", "Dejar de compartir": "Stop sharing", "¿Desactivar el enlace de «": "Disable the link of “", "»?": "”?", "Posibles duplicados": "Possible duplicates", " copias · ": " copies · ", "Dejar una": "Keep one", "¿Enviar las copias sobrantes de «": "Move the extra copies of “", "Sin cambios desde hace un año": "Unchanged for a year", "Reparto automático": "Automatic distribution", "Cada carpeta en una cuenta, equilibrando": "Each folder in one account, balanced", "Cada archivo a la cuenta más libre": "Each file to the emptiest account", "Agrupar por tipo": "Group by type", "Llenar las cuentas en orden": "Fill accounts in order", "Ordenar ahora": "Organise now", "¿Repartir las carpetas entre las cuentas?": "Spread the folders across your accounts?", "Carpetas fijadas a una cuenta": "Folders pinned to an account", "Aún no tienes carpetas.": "No folders yet.", "Limpieza": "Clean-up", "Vaciar la papelera": "Empty trash", "nunca": "never", "a los 7 días": "after 7 days", "a los 30 días": "after 30 days", "a los 90 días": "after 90 days", "Enviar duplicados a la papelera": "Move duplicates to trash", "¿Enviar los duplicados a la papelera?": "Move duplicates to trash?", "Cargando Gestión…": "Loading…", "Mostrar ": "Show ", "Pestañas": "Tabs", "Pestaña al abrir": "Tab on open", "Vista": "View", "Orden por defecto": "Default sort", "Columna Propietario": "Owner column", "Columna Tamaño": "Size column", "Columna Fecha": "Date column", "Filas compactas": "Compact rows", "Zona para arrastrar archivos": "Drag and drop area", "Animaciones": "Animations", "Comportamiento": "Behaviour", "Confirmar antes de ocultar": "Confirm before hiding", "Vaciar la papelera de Launchpad": "Empty Launchpad trash", "Reparto de archivos nuevos": "Where new files go", "Por carpetas": "By folder", "A la cuenta más libre": "Emptiest account", "En orden": "In order", "Mostrar todos los ocultos": "Unhide everything", "Ya se muestran": "All visible", "Ocultar": "Hide", "¿Ocultar este archivo?": "Hide this file?"};
  const KEYS = { 'Gestión': 'files.manage', 'Archivos': 'nav.files' };
  const L = (es) => (document.documentElement.lang === 'es' ? es : KEYS[es] ? window.LPI18n.t(KEYS[es]) : EN[es] ?? es);
  if (!view) return;
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const btn = (text, onclick) => el('button', { type: 'button', className: 'secondary-btn', textContent: text, onclick });
  const size = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : (b / 1048576).toFixed(1) + ' MB';
  const card = (title, ...kids) => el('div', { className: 'gs-card' }, el('h3', { textContent: title }), ...kids);
  const select = (options, value, onchange) => {
    const s = el('select', { onchange: () => onchange(s.value) });
    options.forEach(([v, t]) => s.append(new Option(t, v, false, String(v) === String(value))));
    return s;
  };
  const panel = el('div', { className: 'gs-panel' });
  const url = (p) => 'api/index.php?path=drive/' + p;
  const parse = async (r) => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Error ' + r.status);
    return d;
  };
  const ask = (message, only?) => new Promise((done) => {
    const box = el('dialog', { className: 'gs-dialog' });
    const end = (ok) => { box.close(); box.remove(); done(ok); };
    box.append(el('p', { textContent: message }), el('div', {}, ...(only ? [] : [btn(L('Cancelar'), () => end(false))]), el('button', { type: 'button', className: 'gs-ok', textContent: L('Aceptar'), onclick: () => end(true) })));
    box.oncancel = () => end(false);
    document.body.append(box);
    box.showModal();
  });
  const sure = (message, fn) => ask(message).then((ok) => ok && fn());

  let cache = null;
  let pending = null;
  const info = () => pending || (pending = fetch(url('storage-info'), { credentials: 'include' }).then(parse).finally(() => { pending = null; }));

  // Tarea en segundo plano: el aviso se ve en cualquier pantalla.
  const task = el('div', { className: 'gs-task' });
  let timer = null;
  const watch = async (announce) => {
    clearTimeout(timer);
    let j;
    try { j = await parse(await fetch(url('storage-job'), { credentials: 'include' })); }
    catch (e) { if (task.isConnected) timer = setTimeout(watch, 4000, announce); return; }
    if (!j.running && !announce) return;
    if (!task.isConnected) document.body.append(task);
    if (j.running) {
      task.replaceChildren(el('i', { className: 'gs-spin' }), el('span', { textContent: j.total ? L('Ordenando «') + j.current + L('»… ') + j.done + L(' de ') + j.total : L('Analizando carpetas…') }));
      timer = setTimeout(watch, 1500, true);
      return;
    }
    const list = (t, a) => a?.length ? ' · ' + t + ': ' + a.join(', ') : '';
    const done = j.error || (j.moved ? j.moved + L(' carpetas movidas') : L('Las carpetas ya están ordenadas')) + list(L('Compartidas, sin mover'), j.skipped) + list(L('Con errores'), j.failed);
    task.replaceChildren(el('span', { textContent: done }), btn(L('Cerrar'), () => task.remove()));
    cache = null;
    if (view.classList.contains('gs-on')) load();
  };

  const run = async (path, body) => {
    panel.classList.add('gs-busy');
    try {
      await parse(await fetch(url(path), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    } catch (e) { await ask(e.message, true); }
    if (path === 'storage-balance') watch(true); else await load();
    panel.classList.remove('gs-busy');
  };
  const update = (body) => run('storage-update', body);

  const COLORS = ['#4cc2ff', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb7185', '#2dd4bf', '#9ca3af'];
  const div = (cls, ...kids) => el('div', { className: cls }, ...kids);
  const text = (t, cls = '') => el('span', { textContent: t, className: cls });
  const paint = (node, css) => { node.style.cssText = css; return node; };
  const legend = (rows) => div('gs-legend', ...rows.map(([name, value, color]) => div('gs-item', paint(el('i', {}), 'background:' + color), text(name, 'gs-name'), text(size(value), 'gs-muted'))));
  const kind = (m = '') => m.startsWith('image/') ? 'Imágenes' : m.startsWith('video/') ? 'Vídeos' : m.startsWith('audio/') ? 'Audio' : 'Documentos y otros';

  async function load() {
    panel.classList.toggle('gs-anim', true);
    const first = !cache;
    if (first) { panel.replaceChildren(); window.LaunchpadLoader?.show(L('Cargando Gestión…')); } else render(cache);
    try { pending = null; cache = await info(); } catch (e) { panel.textContent = e.message; return; }
    finally { if (first) window.LaunchpadLoader?.hide(); }
    panel.classList.toggle('gs-anim', first);
    render(cache);
  }

  function render(d) {

    // Espacio total: Launchpad más todas las cuentas.
    const sources = [['Launchpad', d.dbUsed], [L('Chats de IA'), d.app],
      ...d.accounts.map((a) => [a.email, Math.max(a.used, 0)])].map(([n, v], i) => [L(n), v, COLORS[i % COLORS.length]]);
    const used = sources.reduce((n, r) => n + r[1], 0);
    const capacity = d.accounts.reduce((n, a) => n + (a.used >= 0 && a.free >= 0 && a.free < 1e17 ? a.used + a.free : Math.max(a.used, 0)), d.dbQuota);
    const stacked = div('gs-stack', ...sources.filter((r) => r[1] > 0).map((r) => paint(el('i', { title: r[0] }), 'background:' + r[2] + ';width:' + Math.max(r[1] / capacity * 100, 1) + '%')));

    const types = new Map(d.types);
    d.drive.forEach((f) => types.set(kind(f.mime), (types.get(kind(f.mime)) || 0) + f.size));
    const rows = [...types].sort((a, b) => (b[1] as any) - (a[1] as any)).map(([n, v], i) => [L(n), v, COLORS[i % COLORS.length]]);
    const sum = rows.reduce((n, r) => n + r[1], 0);
    let at = 0;
    const slices = rows.map((r) => { const from = at; at += r[1] / sum * 100; return r[2] + ' ' + from + '% ' + at + '%'; });
    const donut = paint(div('gs-donut', div('gs-hole', el('strong', { textContent: size(sum) }), text(L('en archivos'), 'gs-muted'))), sum ? 'background:conic-gradient(' + slices.join(',') + ')' : '');

    const biggest = [...d.drive].sort((a, b) => b.size - a.size).slice(0, 6);
    const big = biggest.map((f, i) => div('gs-big',
      div('gs-item', text(f.name, 'gs-name'), text(size(f.size), 'gs-muted'), btn(L('A la papelera'), () => sure(L('¿Enviar «') + f.name + L('» a la papelera?'), () => run('delete', { ids: [f.id] })))),
      div('gs-stack gs-thin', paint(el('i', {}), 'background:' + COLORS[i] + ';width:' + Math.max(f.size / (biggest[0].size || 1) * 100, 1) + '%'))));

    const some = (rows) => (rows.length ? rows : [text(L('Nada por aquí'), 'gs-muted')]);
    const row = (name, meta, action?) => div('gs-item', text(name, 'gs-name'), text(meta, 'gs-muted'), ...(action ? [action] : []));
    const same = new Map();
    d.drive.forEach((f) => { const k = f.name + '|' + f.size; same.set(k, [...(same.get(k) || []), f]); });
    const dups = [...same.values()].filter((g) => g.length > 1);
    const old = d.drive.filter((f) => Date.now() - Date.parse(f.modified) > 31536e6).sort((a, b) => b.size - a.size).slice(0, 6);
    const connect = () => { location.href = url('storage-connect'); };
    const accounts = d.accounts.map((a, i) => {
      const x = d.account[a.id];
      const save = () => update({ kind: 'account', id: a.id, alias: name.value, paused: paused.checked, reserve: Number(reserve.value) });
      const name = el('input', { type: 'text', value: x.alias, placeholder: x.email, onchange: save });
      const paused = el('input', { type: 'checkbox', checked: x.paused, onchange: save });
      const reserve = el('input', { type: 'number', min: 0, value: x.reserve, onchange: save });
      const info = a.used < 0 ? L('Sesión caducada') : size(a.used) + L(' usados') + (x.paused ? L(' · en pausa') : a.free > 1e17 ? L(' · sin límite') : ' · ' + size(a.free) + L(' libres'));
      const bar = paint(el('i', {}), 'background:' + COLORS[(i + 2) % COLORS.length] + ';width:' + (a.free >= 0 && a.used >= 0 ? a.used / (a.used + a.free || 1) * 100 : 0) + '%');
      return div('gs-account',
        div('gs-item', el('strong', { textContent: x.email, className: 'gs-name' }), btn(L('Quitar'), () => sure(L('¿Quitar esta cuenta?'), () => run('storage-remove', { id: a.id })))),
        text(info, 'gs-muted'), div('gs-stack gs-thin', bar),
        ...(x.full && a.used >= 0 ? [] : [div('gs-warn', text(L('Sin acceso a sus archivos')), btn(L('Reconectar'), connect))]),
        div('gs-fields', el('label', {}, text(L('Nombre')), name), el('label', {}, text(L('Reservar GB')), reserve), el('label', { className: 'gs-switch' }, paused, text(L('No subir aquí')))));
    });

    const pins = d.folders.map((f) => div('gs-item', text(f.name, 'gs-name'),
      select([['', L('Automático')], ...d.accounts.map((a) => [a.id, a.email])], f.pin || '', (v) => update({ kind: 'pin', id: f.id, account: v }))));

    panel.replaceChildren(
      card(L('Almacenamiento'), el('div', {}, el('strong', { className: 'gs-total', textContent: size(used) }), text(L(' de ') + size(capacity), 'gs-muted')), stacked, legend(sources)),
      card(L('Por tipo'), sum ? div('gs-types', donut, legend(rows)) : text(L('Aún no hay archivos.'), 'gs-muted')),
      card(L('Cuentas de Drive'), ...accounts, btn(L('Añadir cuenta de Drive'), connect)),
      card(L('Archivos más grandes'), ...(big.length ? big : [text(L('Sin archivos'), 'gs-muted')])),
      card(L('Carpetas por cuenta'), ...some([...d.tops].sort((a, b) => b.size - a.size).slice(0, 12).map((t) => div('gs-big', row(t.name, t.account + ' · ' + size(t.size)),
        div('gs-stack gs-thin', paint(el('i', {}), 'background:' + COLORS[[...new Set(d.tops.map((x) => x.account))].indexOf(t.account) % COLORS.length] + ';width:' + Math.max(t.size / Math.max(1, ...d.tops.map((x) => x.size)) * 100, 2) + '%')))))),
      card(L('Compartido con enlace'), ...some(d.shared.map((f) => row(f.name, f.owner, btn(L('Dejar de compartir'), () => sure(L('¿Desactivar el enlace de «') + f.name + L('»?'), () => run('storage-unshare', { ids: [f.id] }))))))),
      card(L('Posibles duplicados'), ...some(dups.slice(0, 8).map((g) => row(g[0].name, g.length + L(' copias · ') + size(g[0].size), btn(L('Dejar una'), () => sure(L('¿Enviar las copias sobrantes de «') + g[0].name + L('» a la papelera?'), () => run('delete', { ids: g.slice(1).map((f) => f.id) }))))))),
      card(L('Sin cambios desde hace un año'), ...some(old.map((f) => row(f.name, size(f.size), btn(L('A la papelera'), () => sure(L('¿Enviar «') + f.name + L('» a la papelera?'), () => run('delete', { ids: [f.id] }))))))),
      card(L('Reparto automático'),
        select([['folder', L('Cada carpeta en una cuenta, equilibrando')], ['balanced', L('Cada archivo a la cuenta más libre')], ['type', L('Agrupar por tipo')], ['priority', L('Llenar las cuentas en orden')]], d.mode, (v) => run('storage-mode', { mode: v })),
        btn(L('Ordenar ahora'), () => sure(L('¿Repartir las carpetas entre las cuentas?'), () => run('storage-balance', {}))),),
      card(L('Carpetas fijadas a una cuenta'), ...(pins.length ? pins : [text(L('Aún no tienes carpetas.'), 'gs-muted')])),
      card(L('Limpieza'),
        div('gs-item', text(L('Vaciar la papelera'), 'gs-name'), select([[0, L('nunca')], [7, L('a los 7 días')], [30, L('a los 30 días')], [90, L('a los 90 días')]], d.purgeDays, (v) => update({ kind: 'purge', days: Number(v) }))),
        btn(L('Enviar duplicados a la papelera'), () => sure(L('¿Enviar los duplicados a la papelera?'), () => update({ kind: 'dedupe' })))));
  }

  // La barra de pestañas la crea files-ext.js al abrir Archivos: se espera a que exista.
  const mount = () => {
    const list = view.querySelector('.fx-tabs');
    if (!list || list.querySelector('[data-gs]')) return;
    const tab = el('button', { type: 'button', className: 'fx-tab', textContent: L('Gestión') });
    tab.setAttribute('role', 'tab');
    tab.dataset.gs = '1';
    let previous = null;
    const open = (on) => {
      view.classList.toggle('gs-on', on);
      tab.setAttribute('aria-selected', String(on));
      if (on) {
        [...view.querySelectorAll('button')].find((b) => ['Quitar selección', 'Clear selection'].includes(b.textContent.trim()))?.click();
        previous = list.querySelector('[aria-selected="true"]:not([data-gs])');
        if (previous) { previous.setAttribute('aria-selected', 'false'); previous.classList.remove('active'); }
        load();
      }
    };
    tab.onclick = () => open(true);
    list.addEventListener('click', (e) => {
      const other = (e.target as HTMLElement).closest('.fx-tab:not([data-gs])');
      if (!other || !view.classList.contains('gs-on')) return;
      open(false);
      other.setAttribute('aria-selected', 'true');
      other.classList.add('active');
    });
    list.append(tab);
    list.parentElement.after(panel);
  };
  info().then((d) => { cache = d; }).catch(() => {});
  watch(false);
  const post = (path, body) => fetch(url(path), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(parse);
  // Lo compartido conmigo se oculta en vez de ir a la papelera.
  const hideShared = () => view.querySelectorAll('tr[data-id]').forEach((tr) => {
    const owner = tr.querySelector('.owner-cell');
    if (owner?.dataset.ro) tr.querySelectorAll('.col-actions button').forEach((b) => { if (b.querySelector('span')?.textContent.trim() === 'edit') b.remove(); });
    if (!owner?.dataset.foreign) return;
    tr.querySelectorAll('.col-actions button').forEach((b) => {
      if (b.querySelector('span')?.textContent.trim() !== 'delete') return;
      const hide = el('button', { type: 'button', className: b.className.replace('danger', ''), title: L('Ocultar') }, el('span', { className: 'material-symbols-outlined', textContent: 'visibility_off' }));
      hide.onclick = async (e) => {
        e.stopPropagation();
        if (stored().confirmHide && !(await ask(L('¿Ocultar este archivo?')))) return;
        try { await post('storage-hide', { ids: [tr.dataset.id] }); tr.remove(); } catch (err) { ask(err.message, true); }
      };
      b.replaceWith(hide);
    });
  });
  // Ajustes › Archivos: qué pestañas se ven (se guarda en este navegador).
  const TABS = [['recent', 'Recientes'], ['starred', 'Destacados'], ['shared', 'Compartidos'], ['trash', 'Papelera'], ['gs', 'Gestión']];
  const hidden = () => { try { return JSON.parse(localStorage.getItem('lp-files-tabs')) || []; } catch (_) { return []; } };
  const applyTabs = () => {
    const off = hidden();
    TABS.forEach(([k]) => view.classList.toggle('gs-hide-' + k, off.includes(k)));
    const active = view.querySelector('.fx-tab[aria-selected="true"]');
    if (active && off.includes(active.dataset.fxview || 'gs')) view.querySelector('.fx-tab[data-fxview="mine"]')?.click();
  };
  const stored = () => { try { return JSON.parse(localStorage.getItem('lp-files-prefs')) || {}; } catch (_) { return {}; } };
  const applyPrefs = () => {
    const p = stored();
    ['owner', 'size', 'date', 'drop', 'anim'].forEach((k) => view.classList.toggle('gs-no-' + k, p[k] === false));
    view.classList.toggle('gs-compact', !!p.compact);
  };
  const keep = (k, v) => {
    try { localStorage.setItem('lp-files-prefs', JSON.stringify({ ...stored(), [k]: v })); } catch (_) { /* sin almacenamiento */ }
    applyPrefs();
  };
  const check = (label, on, change) => {
    const box = el('input', { type: 'checkbox', checked: on, onchange: () => change(box.checked) });
    return el('label', { className: 'gs-switch gs-item' }, box, el('span', { textContent: label }));
  };
  const pick = (label, options, value, change) => el('label', { className: 'gs-item' }, el('span', { textContent: label, className: 'gs-name' }), select(options, value, change));
  const prefs = () => {
    const p = stored();
    const head = (t) => el('h3', { textContent: t });
    const flag = (k, label, def) => check(label, p[k] ?? def, (v) => keep(k, v));
    const sorts = [...((document.getElementById('filesSort') as HTMLSelectElement)?.options || [])].map((o) => [o.value, o.textContent]);
    const tabs = TABS.map(([k, name]) => check(L('Mostrar ') + L(name), !hidden().includes(k), (on) => {
      const off = hidden().filter((x) => x !== k).concat(on ? [] : [k]);
      try { localStorage.setItem('lp-files-tabs', JSON.stringify(off)); } catch (_) { /* sin almacenamiento */ }
      applyTabs();
    }));
    const show = btn(L('Mostrar todos los ocultos'), () => post('storage-unhide', {}).then(() => { show.textContent = L('Ya se muestran'); }).catch((e) => ask(e.message, true)));
    const server = (path, body) => post(path, body).then(() => { cache = null; return info(); }).then((d) => { cache = d; }).catch((e) => ask(e.message, true));
    return el('div', { className: 'gs-panel' },
      head(L('Pestañas')), ...tabs,
      pick(L('Pestaña al abrir'), [['mine', L('Mis archivos')], ...TABS.map(([k, n]) => [k, L(n)])], p.tab || 'mine', (v) => keep('tab', v)),
      head(L('Vista')),
      ...(sorts.length ? [pick(L('Orden por defecto'), sorts, p.sort || sorts[0][0], (v) => { keep('sort', v); applySort(); })] : []),
      flag('owner', L('Columna Propietario'), true), flag('size', L('Columna Tamaño'), true), flag('date', L('Columna Fecha'), true),
      flag('compact', L('Filas compactas'), false), flag('drop', L('Zona para arrastrar archivos'), true), flag('anim', L('Animaciones'), true),
      head(L('Comportamiento')), flag('confirmHide', L('Confirmar antes de ocultar'), false),
      pick(L('Vaciar la papelera de Launchpad'), [[0, L('nunca')], [7, L('a los 7 días')], [30, L('a los 30 días')], [90, L('a los 90 días')]], cache?.purgeDays || 0, (v) => server('storage-update', { kind: 'purge', days: Number(v) })),
      pick(L('Reparto de archivos nuevos'), [['folder', L('Por carpetas')], ['balanced', L('A la cuenta más libre')], ['type', L('Por tipo')], ['priority', L('En orden')]], cache?.mode || 'folder', (v) => server('storage-mode', { mode: v })),
      show);
  };
  const applySort = () => {
    const sort = document.getElementById('filesSort');
    const wanted = stored().sort;
    if (sort && wanted && (sort as HTMLInputElement).value !== wanted) { (sort as HTMLInputElement).value = wanted; sort.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  // Al entrar en Archivos: se espera a que existan las pestañas (se cargan bajo demanda).
  const opened = (tries = 0) => {
    if (!view.querySelector('.fx-tab')) { if (tries < 30) setTimeout(opened, 150, tries + 1); return; }
    applySort();
    const tab = stored().tab;
    if (tab && tab !== 'mine' && !hidden().includes(tab)) view.querySelector(tab === 'gs' ? '[data-gs]' : '.fx-tab[data-fxview="' + tab + '"]')?.click();
  };
  document.querySelector('.nav-item[data-view="files"]')?.addEventListener('click', () => setTimeout(opened, 200));
  applyPrefs();
  const modal = document.getElementById('modalBody');
  if (modal) new MutationObserver(() => {
    const tabs = modal.querySelector('.settings-tabs');
    if (!tabs || tabs.querySelector('[data-stab="archivos"]')) return;
    const tab = el('button', { type: 'button', className: 'settings-tab', textContent: L('Archivos') });
    tab.dataset.stab = 'archivos';
    tab.onclick = () => {
      tabs.querySelectorAll('.settings-tab').forEach((t) => t.classList.toggle('active', t === tab));
      modal.querySelector('#settingsBody')?.replaceChildren(prefs());
    };
    tabs.append(tab);
  }).observe(modal, { childList: true, subtree: true });
  // Acciones de los menús contextuales: se recuerda sobre qué fila se abrieron.
  let lastRow = null;
  ['contextmenu', 'click'].forEach((type) => document.addEventListener(type, (e) => {
    const tr = (e.target as HTMLElement).closest('tr[data-id]');
    if (tr) lastRow = tr;
    const act = (e.target as HTMLElement).closest('[data-act="lpshare"],[data-act="lphide"]');
    if (type !== 'click' || !act || !lastRow) return;
    const row = lastRow;
    const id = row.dataset.id;
    (act.closest('[role="menu"], #fileCtx') || act.parentElement).remove();
    if (act.dataset.act === 'lpshare') window.lpShare?.(id.split('.')[0], row.cells[0].textContent.trim());
    else {
      const go = () => post('storage-hide', { ids: [id] }).then(() => row.remove()).catch((err) => ask(err.message, true));
      if (stored().confirmHide) sure(L('¿Ocultar este archivo?'), go); else go();
    }
  }, true));
  new MutationObserver(() => { mount(); hideShared(); applyTabs(); }).observe(view, { childList: true, subtree: true });
  mount();
})();
