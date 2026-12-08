/**
 * Launchpad — Dictado por voz (bloque D3) para el chat normal y el chat rápido.
 * Usa SpeechRecognition (o webkitSpeechRecognition). Muestra el texto provisional y el definitivo mientras se habla.
 * En algunos navegadores el reconocimiento lo procesa el servicio de voz del propio navegador (no es local).
 *
 *   LPVoice.supported() → boolean
 *   LPVoice.attach(textarea, button, { t: (clave) => texto, lang: () => 'es'|'en', onState?: (estado) => void }) → { stop() }
 * Estados: idle | listening | denied | error | nospeech
 */
(function () {
  'use strict';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const BCP = { es: 'es-ES', en: 'en-GB' };

  function supported() { return !!SR; }

  function attach(ta, btn, o) {
    o = o || {};
    const t = o.t || ((k) => k);
    let rec = null;
    let base = '';       // texto que había antes de empezar a dictar
    let finals = '';     // fragmentos ya definitivos de esta sesión
    let state = 'idle';
    const live = document.createElement('span');
    live.className = 'aix-voice-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    btn.insertAdjacentElement('afterend', live);

    function setState(s, msg) {
      state = s;
      btn.classList.toggle('on', s === 'listening');
      btn.classList.toggle('err', s === 'denied' || s === 'error');
      btn.setAttribute('aria-pressed', s === 'listening' ? 'true' : 'false');
      const label = s === 'listening' ? t('voiceListening') : t('voiceStart');
      btn.title = label; btn.setAttribute('aria-label', label);
      live.textContent = s === 'idle' ? '' : (msg || (s === 'listening' ? t('voiceListening') : s === 'denied' ? t('voiceDenied') : s === 'nospeech' ? t('voiceNoSpeech') : t('voiceError')));
      live.className = 'aix-voice-live' + (s === 'denied' || s === 'error' ? ' err' : '');
      if (o.onState) { try { o.onState(s); } catch (_) { /* noop */ } }
    }
    function paint(interim) {
      const sep = base && !/\s$/.test(base) ? ' ' : '';
      ta.value = base + (finals || interim ? sep : '') + finals + interim;
      ta.dispatchEvent(new Event('input', { bubbles: true })); // el chat ajusta la altura y guarda el borrador
    }
    function stop() { if (rec) { try { rec.stop(); } catch (_) { /* ya parado */ } } }
    function start() {
      if (!SR) return;
      const l = (o.lang && o.lang()) || 'es';
      rec = new SR();
      rec.lang = BCP[l] || l;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      base = ta.value; finals = '';
      let failed = false;
      rec.onstart = () => setState('listening');
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finals += (finals ? ' ' : '') + r[0].transcript.trim();
          else interim += r[0].transcript;
        }
        paint(interim);
      };
      rec.onerror = (e) => {
        failed = true;
        const c = e && e.error;
        if (c === 'not-allowed' || c === 'service-not-allowed') setState('denied');
        else if (c === 'no-speech') setState('nospeech');
        else if (c === 'aborted') failed = false;
        else setState('error');
      };
      rec.onend = () => {
        paint('');
        rec = null;
        if (!failed) setState('idle');
        else setTimeout(() => { if (!rec && state !== 'listening') setState('idle'); }, 4000);
      };
      try { rec.start(); } catch (_) { setState('error'); rec = null; }
    }
    btn.addEventListener('click', (e) => { e.preventDefault(); if (rec) stop(); else start(); });
    setState('idle');
    return { stop: stop };
  }

  window.LPVoice = { supported: supported, attach: attach };
})();
