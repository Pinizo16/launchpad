/**
 * Launchpad — IAs: conversación por voz. Bucle escuchar → enviar → esperar respuesta → leerla en voz alta → escuchar…
 * Usa SpeechRecognition (entrada) y speechSynthesis (salida) del navegador; no envía audio a ningún servidor propio.
 *   LPVoiceChat.attach(btn, { K, T, lang: () => 'es'|'en' }) → { stop() }
 *   LPVoiceChat.diagnose() → informe de por qué aparece (o no) el botón; ver docs/voz-esfera.md
 * K = window.LPAI._ (estado y utilidades del chat). Lo carga js/ai/ai-ext.js (módulo «aivoicechat»).
 * Al activarlo se abre un overlay a pantalla completa (css/ai/ai-voice-orb.css + js/ai/ai-voice-orb.js, módulo «aivoiceorb»). El
 * overlay solo REFLEJA el estado (listening | thinking | speaking | idle): la lógica del bucle es la de siempre. Si el módulo
 * de la esfera no carga, se usa la barra pequeña de antes.
 */
(function () {
  'use strict';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const BCP = { es: 'es-ES', en: 'en-GB' };
  const supported = () => !!SR && 'speechSynthesis' in window;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const CAPS_KEY = 'lp_voice_caps';
  const readCaps = () => { try { return localStorage.getItem(CAPS_KEY) !== '0'; } catch (_) { return true; } };
  const saveCaps = (v) => { try { localStorage.setItem(CAPS_KEY, v ? '1' : '0'); } catch (_) { /* sin almacenamiento */ } };

  /**
   * Amplitud (0..1) con la que «late» la esfera mientras habla. speechSynthesis no da audio que analizar, así que se
   * combina un impulso por palabra/frase (eventos boundary, que decae) con una base suave; si hace más de 650 ms que no
   * llega ningún evento (muchas voces de red no los emiten) se usa una envolvente simulada parecida al ritmo del habla.
   */
  function speechEnvelope(now, lastBoundary, impulse) {
    const fresh = now - lastBoundary < 650;
    // frecuencias bajas a propósito: ondas lentas, no vibración
    const sim = clamp(0.5 + 0.3 * Math.sin(now / 520) * Math.sin(now / 1500 + 1) + 0.2 * Math.sin(now / 330), 0, 1);
    const base = fresh ? 0.22 + 0.1 * Math.sin(now / 700) : 0.18 + 0.5 * sim;
    return clamp(base + impulse * 0.45, 0, 1);
  }


  /* ---------- números en palabras (red de seguridad: el prompt ya pide escribirlos hablados) ---------- */
  // Chrome lee «250.000» como «250, cero, cero, cero». Solo se tocan los casos claros: enteros con separador de miles
  // (. en español, , en inglés) y enteros pelados de 5 o más cifras. Decimales, fechas, versiones y años (4 cifras) se dejan.
  const ES_U = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
  const ES_T = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
  const ES_H = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
  const apo = (w) => w.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un'); // «veintiún mil», «treinta y un millones»
  function esBelow1000(n, apocope) { // 1..999
    let out;
    if (n === 100) out = 'cien';
    else {
      const h = Math.floor(n / 100), r = n % 100, parts = [];
      if (h) parts.push(ES_H[h]);
      if (r) parts.push(r < 30 ? ES_U[r] : ES_T[Math.floor(r / 10)] + (r % 10 ? ' y ' + ES_U[r % 10] : ''));
      out = parts.join(' ');
    }
    return apocope ? apo(out) : out;
  }
  function esWords(n, apocope) { // 1..999.999
    const th = Math.floor(n / 1000), r = n % 1000, parts = [];
    if (th) parts.push(th === 1 ? 'mil' : esBelow1000(th, true) + ' mil');
    if (r) parts.push(esBelow1000(r, apocope));
    return parts.join(' ');
  }
  function esNumber(n) { // 0..999.999.999.999
    if (n === 0) return 'cero';
    const m = Math.floor(n / 1e6), r = n % 1e6, parts = [];
    if (m) parts.push(m === 1 ? 'un millón' : esWords(m, true) + ' millones');
    if (r) parts.push(esWords(r, false));
    return parts.join(' ');
  }
  const EN_U = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const EN_T = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  function enBelow100(n) { return n < 20 ? EN_U[n] : EN_T[Math.floor(n / 10)] + (n % 10 ? '-' + EN_U[n % 10] : ''); }
  function enBelow1000(n) {
    const h = Math.floor(n / 100), r = n % 100;
    return (h ? EN_U[h] + ' hundred' + (r ? ' and ' : '') : '') + (r ? enBelow100(r) : '');
  }
  function enNumber(n) {
    if (n === 0) return 'zero';
    const parts = [];
    [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']].forEach((u) => {
      const q = Math.floor(n / (u[0] as any)); n %= (u[0] as any);
      if (q) parts.push(enBelow1000(q) + ' ' + u[1]);
    });
    if (n) parts.push(enBelow1000(n));
    return parts.join(' ');
  }
  function spokenNumbers(text, lang) {
    const es = lang === 'es' || lang === 'es-ES';
    const word = (digits) => {
      const n = parseInt(digits.replace(/[.,\s]/g, ''), 10);
      if (!isFinite(n) || n >= 1e12) return digits;
      return es ? esNumber(n) : enNumber(n);
    };
    const grouped = es ? /(?<![\w.,])(\d{1,3}(?:\.\d{3})+)(?![\d\w]|[.,]\d)/g : /(?<![\w.,])(\d{1,3}(?:,\d{3})+)(?![\d\w]|[.,]\d)/g;
    return String(text == null ? '' : text).replace(grouped, (m, d) => word(d)).replace(/(?<![\w.,/:-])(\d{5,12})(?![\w]|[.,]\d)/g, (m, d) => word(d));
  }

  /* ---------- eco: ¿lo que oye el micrófono es la propia voz de la IA saliendo por los altavoces? ---------- */
  const normWords = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter(Boolean);
  function isEcho(heard, spoken) {
    const h = normWords(heard);
    if (!h.length) return true;
    const sp = new Set(normWords(spoken));
    if (!sp.size) return false;
    const hit = h.filter((w) => sp.has(w)).length;
    return hit / h.length >= 0.6;
  }

  /* ---------- hablar mientras se genera: qué frases nuevas hay que decir ---------- */
  /**
   * Devuelve las frases nuevas de la respuesta en curso `am` (mensaje del asistente) y actualiza `hv` ({said, cLen}):
   *  · el <status> de una solicitud con herramientas (la frase de «déjame comprobarlo…») en cuanto la herramienta se pide;
   *  · el texto de la respuesta, frase a frase según llega (sin esperar al final); `final` vuelca lo que quede.
   * No habla bloques de código ni lo que está entre ``` sin cerrar.
   */
  function harvest(am, hv, final) {
    const out = [];
    const steps = (am && am.steps) || [];
    steps.forEach((st, i) => {
      if (st.auto || st.mem || hv.said[i]) return;
      const usesTool = (st.tools && st.tools.length) || st.pendingTool;
      if (st.status && usesTool && !st.answerAt) { hv.said[i] = true; out.push(st.status); }
    });
    const content = String((am && am.content) || '');
    if (content.length < hv.cLen) hv.cLen = 0; // el texto se reinició (nueva solicitud)
    let pending = content.slice(hv.cLen);
    const fence = pending.indexOf('```');
    if (!final && fence >= 0 && (pending.match(/```/g) || []).length % 2 === 1) pending = pending.slice(0, fence); // bloque de código aún abierto
    if (!pending.trim()) { if (final) hv.cLen = content.length; return out; }
    let cut = 0;
    const re = /[.!?…]+["')\]»”]*(\s+|$)|\n+/g; let m;
    while ((m = re.exec(pending))) { if (m[1] === '' && !final) continue; cut = m.index + m[0].length; }
    if (!cut && !final && pending.length > 240) { // frase larguísima sin punto: se corta en la última coma/espacio
      const k = Math.max(pending.lastIndexOf(', ', 200), pending.lastIndexOf(' ', 200));
      cut = k > 40 ? k + 1 : 0;
    }
    if (final) cut = pending.length;
    if (cut) { const seg = pending.slice(0, cut).trim(); hv.cLen += cut; if (seg) out.push(seg); }
    return out;
  }

  /** ¿Por qué aparece o no el botón de conversación por voz? Se puede llamar desde la consola: LPVoiceChat.diagnose(). */
  function diagnose() {
    let policy = null;
    try { const p = (document as any).permissionsPolicy || (document as any).featurePolicy; policy = !!(p && typeof p.allowsFeature === 'function' && !p.allowsFeature('microphone')); } catch (_) { /* noop */ }
    const ext = window.LPAIExt;
    const prefs = ext && typeof ext.prefs === 'function' ? ext.prefs() : null;
    const ver = (((document.querySelector('script[src*="js/core/ext.js"]') || {}) as HTMLInputElement).src || '').split('?')[1] || null;
    const r = ({
      contextoSeguro: !!window.isSecureContext,
      speechRecognition: !!SR,
      speechSynthesis: 'speechSynthesis' in window,
      microfonoBloqueadoPorPermissionsPolicy: policy,
      ajusteExtrasVozActivado: prefs ? prefs.voice !== false : null, // Ajustes › IAs › Extras
      modulosCargados: { LPExt: !!window.LPExt, LPAIExt: !!ext, LPVoice: !!window.LPVoice, LPVoiceChat: true, LPVoiceOrb: !!window.LPVoiceOrb },
      versionDeAssets: ver, // ?v= de ext.js; si no coincide con app/index.html, el navegador sirve JS antiguo
      botonMicEnPagina: !!document.querySelector('.aix-mic'),
      botonConversacionEnPagina: !!document.querySelector('.aix-talk'),
    } as Record<string, any>);
    const why = [];
    if (!r.contextoSeguro) why.push('La página no es un contexto seguro: usa HTTPS o localhost.');
    if (!r.speechRecognition) why.push('Este navegador no tiene SpeechRecognition (Firefox; en Brave está desactivado). Prueba Chrome o Edge.');
    if (!r.speechSynthesis) why.push('Este navegador no tiene speechSynthesis.');
    if (r.ajusteExtrasVozActivado === false) why.push('El ajuste Ajustes › IAs › Extras (voz) está desactivado.');
    if (policy) why.push('El servidor bloquea el micrófono (Permissions-Policy): .htaccess debe decir microphone=(self).');
    if (!r.modulosCargados.LPAIExt) why.push('El módulo del chat (ai-ext.js) no se ha cargado: abre la vista IAs y mira la consola (Network/Console).');
    if (!why.length && !r.botonConversacionEnPagina) why.push('Todo parece correcto pero el botón no está en la página: abre la vista IAs y mira errores en consola; ejecuta npm run stamp si has cambiado JS.');
    r.motivos = why;
    return r;
  }

  /** Texto apto para leer: sin código, tablas, enlaces, LaTeX ni símbolos de Markdown. */
  function speakable(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/\$[^$\n]+\$/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/^\s{0,3}#{1,6}\s*/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/[*_`>~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function attach(btn, o) {
    const K = o.K, T = o.T;
    let on = false, rec = null, bar = null, phase = 'idle', token = 0, muted = false, useBar = false;
    let ov = null, envTimer = 0, imp = 0, micImp = 0, lastB = 0, talking = false, capsOn = readCaps();
    let queue = [], speakingNow = false, lastSpoken = '', curChunk = '', mode = 'idle'; // mode: 'turn' mientras hay una respuesta en curso
    const bargeOn = true; // interrumpir hablando (el botón/toque de «Interrumpir» funciona siempre)
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const lang = () => BCP[(o.lang && o.lang()) || 'es'] || 'es-ES';
    const LABEL = { listening: 'talkListening', thinking: 'talkThinking', speaking: 'talkSpeaking', paused: 'talkPaused' };
    const orbState = (p) => (p === 'listening' || p === 'thinking' || p === 'speaking' ? p : 'idle');

    /* ---------- barra pequeña (solo si la esfera no se pudo cargar) ---------- */
    function paintBar(msg?) {
      if (!on || !useBar) { if (bar) { bar.remove(); bar = null; } return; }
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'aix-talk-bar'; bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
        bar.innerHTML = '<span class="aix-talk-dot"></span><span class="aix-talk-txt"></span><button type="button" class="aix-talk-stop"></button>';
        bar.querySelector('.aix-talk-stop').addEventListener('click', () => stop());
        const comp = document.querySelector('.ai-comp-row');
        if (comp && comp.parentElement) comp.parentElement.insertBefore(bar, comp); else document.body.append(bar);
      }
      bar.dataset.phase = phase;
      bar.querySelector('.aix-talk-txt').textContent = msg || T(LABEL[phase] || 'talkListening');
      bar.querySelector('.aix-talk-stop').textContent = T('talkStop');
    }

    /* ---------- overlay a pantalla completa ---------- */
    function paintOverlay(msg?) {
      if (!ov) return;
      ov.el.dataset.state = phase;
      ov.status.textContent = msg || T(LABEL[phase] || 'talkListening');
      ov.mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
      ov.mute.querySelector('.lbl').textContent = T(muted ? 'talkUnmute' : 'talkMute');
      ov.mute.querySelector('.ic').innerHTML = K.ic(muted ? 'mic_off' : 'mic');
      ov.caps.setAttribute('aria-pressed', capsOn ? 'true' : 'false');
      ov.caps.querySelector('.lbl').textContent = T(capsOn ? 'talkCapsHide' : 'talkCapsShow');
      ov.cap.hidden = !capsOn;
      const canInterrupt = phase === 'speaking' || phase === 'thinking';
      ov.interrupt.querySelector('.lbl').textContent = T('talkInterrupt');
      if (!canInterrupt && document.activeElement === ov.interrupt) ov.end.focus(); // el foco no se pierde al ocultarlo
      ov.interrupt.hidden = !canInterrupt;
      if (ov.orb) ov.orb.setState(orbState(phase));
    }
    const setCap = (who, text) => { if (ov) ov[who].textContent = text || ''; };

    function startEnv() {
      stopEnv();
      let lastT = performance.now();
      envTimer = setInterval(() => {
        const now = performance.now(), dt = now - lastT; lastT = now;
        imp *= Math.exp(-dt / 420); micImp *= Math.exp(-dt / 500);
        let lv = 0;
        if (phase === 'speaking') lv = talking ? speechEnvelope(now, lastB, imp) : 0.06;
        else if (phase === 'listening') lv = clamp(micImp * 0.8, 0, 1); // late al llegar palabras del reconocimiento
        if (ov && ov.orb) ov.orb.setLevel(lv);
      }, 50);
    }
    function stopEnv() { if (envTimer) { clearInterval(envTimer); envTimer = 0; } }

    const setInert = (mine, v) => {
      if (v) {
        [...document.body.children].forEach((c) => {
          if (c === mine.el || (c as HTMLElement).inert || /^(SCRIPT|STYLE|LINK)$/.test(c.tagName) || c.id === 'toastContainer' || c.classList.contains('lp-ring')) return;
          (c as HTMLElement).inert = true; mine.inerted.push(c);
        });
      } else { mine.inerted.forEach((c) => { c.inert = false; }); mine.inerted = []; }
    };

    function openOverlay() {
      if (ov || useBar) return;
      const el = document.createElement('div');
      el.className = 'aix-vo'; el.style.display = 'none'; // hasta que cargue el CSS no se ve a medias
      el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', T('talkOverlay'));
      el.innerHTML = '<div class="aix-vo-stage"></div>' +
        '<p class="aix-vo-status" role="status" aria-live="polite"></p>' +
        '<div class="aix-vo-cap"><p class="you"></p><p class="ai"></p></div>' +
        '<div class="aix-vo-ctl">' +
        '<button type="button" class="aix-vo-btn" data-act="interrupt" hidden><span class="ic"></span><span class="lbl"></span></button>' +
        '<button type="button" class="aix-vo-btn" data-act="mute" aria-pressed="false"><span class="ic"></span><span class="lbl"></span></button>' +
        '<button type="button" class="aix-vo-btn" data-act="caps" aria-pressed="true"><span class="ic"></span><span class="lbl"></span></button>' +
        '<button type="button" class="aix-vo-end" data-act="end"><span class="ic"></span><span class="lbl"></span></button></div>';
      const q = (s) => el.querySelector(s);
      const mine = ov = {
        el, stage: q('.aix-vo-stage'), status: q('.aix-vo-status'), cap: q('.aix-vo-cap'), you: q('.you'), ai: q('.ai'),
        mute: q('[data-act="mute"]'), caps: q('[data-act="caps"]'), end: q('[data-act="end"]'), interrupt: q('[data-act="interrupt"]'), orb: null, inerted: [],
      };
      mine.caps.querySelector('.ic').innerHTML = K.ic('closed_caption');
      mine.end.querySelector('.ic').innerHTML = K.ic('call_end');
      mine.end.querySelector('.lbl').textContent = T('talkStop');
      mine.end.setAttribute('aria-label', T('talkStop'));
      mine.interrupt.querySelector('.ic').innerHTML = K.ic('front_hand');
      mine.interrupt.addEventListener('click', () => userInterrupt());
      mine.stage.addEventListener('click', () => userInterrupt()); // tocar la esfera mientras habla también interrumpe
      mine.mute.addEventListener('click', () => setMuted(!muted));
      mine.caps.addEventListener('click', () => { capsOn = !capsOn; saveCaps(capsOn); paintOverlay(); });
      mine.end.addEventListener('click', () => stop());
      el.addEventListener('keydown', (e) => { // el foco se queda dentro del overlay mientras está abierto
        if (e.key !== 'Tab') return;
        const f = [...el.querySelectorAll('button:not([disabled])')];
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (!el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
      document.body.append(el);
      paintOverlay();
      window.LPExt.load('aivoiceorb').then((Orb) => {
        if (ov !== mine) return; // se cerró mientras cargaba
        mine.orb = Orb.mount(mine.stage);
        el.style.display = '';
        document.body.classList.add('aix-vo-open');
        setInert(mine, true);
        requestAnimationFrame(() => el.classList.add('show'));
        paintOverlay();
        startEnv();
        mine.end.focus();
      }).catch((e) => {
        console.error(e);
        if (ov !== mine) return;
        ov = null; el.remove(); useBar = true; paintBar(); // sin esfera: la barra de siempre
      });
    }

    function closeOverlay(after) {
      const mine = ov;
      if (!mine) { if (after) after(); return; }
      ov = null; stopEnv();
      setInert(mine, false);
      document.body.classList.remove('aix-vo-open');
      try { btn.focus({ preventScroll: true }); } catch (_) { /* noop */ }
      mine.el.classList.add('closing');
      const done = () => {
        mine.el.classList.remove('show');
        setTimeout(() => { if (mine.orb) mine.orb.destroy(); mine.el.remove(); if (after) after(); }, 380);
      };
      if (mine.orb) mine.orb.dissolve().then(done, done); else done();
    }

    function setPhase(p, msg?) { phase = p; if (ov) paintOverlay(msg); else paintBar(msg); }

    function stop(msg?) {
      on = false; token++; muted = false; talking = false; imp = 0; micImp = 0; mode = 'idle';
      cancelSpeech(); abortGeneration(); K.st.voice = false;
      if (rec) { try { rec.abort(); } catch (_) { /* noop */ } rec = null; }
      try { window.speechSynthesis.cancel(); } catch (_) { /* noop */ }
      btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false');
      btn.title = T('talkStart'); btn.setAttribute('aria-label', T('talkStart'));
      if (ov && msg) ov.status.textContent = msg; // el aviso (toast) saldría detrás del overlay: se muestra al cerrarlo
      closeOverlay(msg ? () => K.toast(msg, 'error') : null);
      paintBar();
    }

    /** Silenciar micrófono / pausar escucha: no cierra la conversación; la IA puede seguir hablando. */
    function setMuted(v) {
      muted = !!v;
      if (!on) return;
      if (muted && phase === 'listening') {
        token++; // lo que reconocía se descarta; el onend viejo ya no actúa
        if (rec) { try { rec.abort(); } catch (_) { /* noop */ } rec = null; }
        const ta = document.querySelector('#aiInput');
        if (ta) { (ta as HTMLInputElement).value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); }
        setCap('you', '');
        setPhase('paused');
      } else if (muted && rec && (phase === 'speaking' || phase === 'thinking')) {
        try { rec.abort(); } catch (_) { /* noop */ } rec = null; // sin micrófono tampoco se puede interrumpir hablando
        paintOverlay();
      } else if (!muted && phase === 'paused') {
        token++; setPhase('listening'); listen();
      } else paintOverlay();
    }

    /* ---------- voz de salida: cola en streaming ---------- */
    const spokenContext = () => (lastSpoken + ' ' + curChunk + ' ' + queue.slice(0, 2).join(' ')).slice(-700); // incluye la frase que suena AHORA: es la que más se cuela por el micrófono
    function cancelSpeech() {
      queue = []; speakingNow = false; talking = false; curChunk = '';
      try { window.speechSynthesis.cancel(); } catch (_) { /* noop */ }
    }
    function abortGeneration() {
      const s = K.st.streaming; // la respuesta en curso (la misma que corta el botón «Detener» del chat)
      if (!s || !s.ac) return;
      try { if (s.dlg) s.dlg.close(false); } catch (_) { /* noop */ }
      try { s.ac.abort(); } catch (_) { /* noop */ }
    }
    /** Mientras hay respuesta en curso la esfera alterna: azul si suena una frase, pensando si espera (modelo o herramienta). */
    function refreshPhase() { if (on && mode === 'turn') { const p = speakingNow ? 'speaking' : 'thinking'; if (p !== phase) setPhase(p); } }
    function enqueue(text) {
      const clean = spokenNumbers(speakable(text), (o.lang && o.lang()) || 'es');
      if (!clean.trim()) return;
      (clean.match(/[^.!?¡¿\n]{1,220}[.!?\n]?/g) || [clean]).forEach((x) => { const t = x.trim(); if (t) queue.push(t); }); // trozos cortos: Chrome corta los enunciados largos
      pump();
    }
    function pump() {
      if (speakingNow || !queue.length || !on) return;
      const synth = window.speechSynthesis, chunk = queue.shift(), L = lang(), pre = L.slice(0, 2);
      const voices = synth.getVoices();
      const voice = voices.find((v) => v.lang === L) || voices.find((v) => v.lang.slice(0, 2) === pre);
      const u = new SpeechSynthesisUtterance(chunk);
      u.lang = L; if (voice) u.voice = voice;
      speakingNow = true; talking = true; curChunk = chunk; lastB = 0; imp = Math.max(imp, 0.6);
      const done = () => {
        if ((u as any)._done) return; (u as any)._done = true;
        speakingNow = false; talking = false; curChunk = ''; lastSpoken = (lastSpoken + ' ' + chunk).slice(-400);
        if (!on) return;
        if (queue.length) pump(); else refreshPhase();
      };
      u.onstart = () => { imp = Math.max(imp, 0.8); lastB = performance.now(); setCap('ai', chunk); };
      u.onboundary = (e) => { lastB = performance.now(); imp = Math.max(imp, e && e.name === 'sentence' ? 1 : 0.6 + Math.random() * 0.35); };
      u.onend = done; u.onerror = done;
      refreshPhase();
      synth.speak(u);
    }

    /* ---------- interrumpir ---------- */
    function interruptNow() { token++; mode = 'idle'; cancelSpeech(); abortGeneration(); micImp = 0.8; } // token++ invalida el bucle del turno
    /** Botón «Interrumpir» o toque en la esfera: corta la voz y la respuesta y pasa a escuchar. */
    function userInterrupt() {
      if (!on || (phase !== 'speaking' && phase !== 'thinking')) return;
      interruptNow();
      if (rec) { try { rec.abort(); } catch (_) { /* noop */ } rec = null; }
      setCap('ai', ''); setPhase('listening');
      if (!muted) listen(); else setPhase('paused');
    }

    /* ---------- entrada: escuchar (y, durante la respuesta, oír si me interrumpen) ---------- */
    function listen(barge?) {
      if (!on) return;
      if (muted) { if (!barge) setPhase('paused'); return; }
      let my = barge ? token : ++token;
      const me = rec = new SR();
      me.lang = lang(); me.continuous = false; me.interimResults = true; me.maxAlternatives = 1;
      let finalText = '', heard = false, adopted = !barge; // un oyente de interrupción solo «se adopta» si oye algo que no es el eco de la IA
      const ta = document.querySelector('#aiInput');
      const adopt = (interrupting) => {
        if (adopted) return; adopted = true;
        if (interrupting) interruptNow(); else token++;
        my = token; mode = 'idle';
        setCap('ai', ''); setPhase('listening');
      };
      me._adopt = adopt;
      me.onstart = () => { if (adopted) setPhase('listening'); };
      me.onspeechstart = () => { if (adopted) micImp = Math.max(micImp, 0.7); };
      me.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText += (finalText ? ' ' : '') + r[0].transcript.trim(); else interim += r[0].transcript;
        }
        const txt = (finalText + ' ' + interim).trim();
        if (!adopted) {
          if (txt.length < 4 || isEcho(txt, spokenContext())) { finalText = ''; return; } // eco de los altavoces o ruido: se ignora
          adopt(true);
        }
        heard = !!txt;
        micImp = Math.max(micImp, 0.55);
        setCap('you', txt);
        if (ta) { (ta as HTMLInputElement).value = txt; ta.dispatchEvent(new Event('input', { bubbles: true })); }
      };
      me.onerror = (e) => {
        const c = e && e.error;
        if (c === 'not-allowed' || c === 'service-not-allowed') { rec = null; stop(T('voiceDenied')); }
        else if (c === 'audio-capture' && adopted) { rec = null; stop(T('voiceNoMic')); }
        else if (c === 'network' && adopted) { rec = null; stop(T('voiceNetwork')); }
        // no-speech / aborted: se vuelve a escuchar en onend (o lo reinicia el bucle del turno)
      };
      me.onend = () => {
        if (rec === me) rec = null;
        if (!on || !adopted || my !== token) return;
        if (muted) { setPhase('paused'); return; }
        if (finalText) submit(finalText);
        else setTimeout(listen, heard ? 200 : 400); // silencio: sigue escuchando
      };
      try { me.start(); } catch (_) { rec = null; if (adopted) stop(T('voiceError')); }
    }

    /** Un turno: envía lo dicho y va HABLANDO la respuesta según se genera (frases de estado entre herramientas incluidas). */
    async function submit(text) {
      const my = ++token;
      const ta = document.querySelector('#aiInput'), send = document.querySelector('#aiSend');
      if (!ta || !send || K.st.streaming) { setTimeout(listen, 800); return; }
      mode = 'turn';
      (ta as HTMLInputElement).value = text; ta.dispatchEvent(new Event('input', { bubbles: true }));
      setCap('you', text); setCap('ai', '');
      setPhase('thinking');
      send.click();
      const hv = { said: {}, cLen: 0, err: false };
      const t0 = Date.now();
      let started = false, lastBarge = 0;
      for (;;) {
        if (!on || my !== token) return; // interrumpido o terminado
        const streaming = !!K.st.streaming;
        if (streaming) started = true;
        const done = started ? !streaming : Date.now() - t0 > 4000;
        const msgs = (K.st.chat && K.st.chat.messages) || [];
        const am = msgs[msgs.length - 1];
        const live = am && am.role === 'assistant' ? am : null;
        if (live) harvest(live, hv, done).forEach((x) => enqueue(x));
        if (done && live && live.error && !hv.err) { hv.err = true; enqueue(T('talkError')); }
        // oyente de interrupción: mientras piensa o habla, si la persona dice algo se corta todo y se la escucha
        if (bargeOn && !muted && !rec && Date.now() - lastBarge > 500) { lastBarge = Date.now(); listen(true); }
        if (done && !queue.length && !speakingNow) break;
        await sleep(120);
      }
      if (!on || my !== token) return;
      mode = 'idle';
      if (rec && rec._adopt) rec._adopt(false); // el oyente de interrupción pasa a ser el de siempre: no se pierde nada de lo dicho
      else listen();
    }

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (on) { stop(); return; }
      if (K.st.streaming) return;
      on = true; muted = false; mode = 'idle'; K.st.voice = true; btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); // K.st.voice: el chat sabe que es una conversación por voz
      btn.title = T('talkStop'); btn.setAttribute('aria-label', T('talkStop'));
      openOverlay();
      setPhase('listening');
      listen();
    });
    document.addEventListener('keydown', (e) => { if (on && e.key === 'Escape') { e.preventDefault(); stop(); } });
    btn.title = T('talkStart'); btn.setAttribute('aria-label', T('talkStart')); btn.setAttribute('aria-pressed', 'false');
    return { stop: stop };
  }

  window.LPVoiceChat = { supported: supported, attach: attach, diagnose: diagnose, _t: { speakable: speakable, speechEnvelope: speechEnvelope, spokenNumbers: spokenNumbers, isEcho: isEcho, harvest: harvest } };
})();
