/**
 * Launchpad — Gestión de contexto del chat de IA.
 *  - Estima los tokens del historial (y usa el uso real que informa el proveedor cuando existe).
 *  - Conoce la ventana de contexto del modelo configurado (tabla por familia + ajuste manual).
 *  - Cuando el historial se acerca al límite pide a la IA un RESUMEN INTERNO de la conversación.
 *    El resumen NUNCA se muestra: se guarda en estado privado (localStorage por chat) y se antepone,
 *    dentro de <internal_summary>…</internal_summary>, al siguiente mensaje del usuario que se envía al modelo.
 *    Los mensajes anteriores al resumen dejan de enviarse (el historial tokenizado se reinicia).
 * Expuesto como window.LPContext.
 */
(function () {
  'use strict';
  const KEY = 'lp.ai.summary.v1:';
  const OVERRIDE_KEY = 'lp.ai.ctxwin.v1';
  const CHARS_PER_TOKEN = 3.6;   // estimación prudente para español/inglés/código
  const TRIGGER = 0.8;           // se resume al llegar al 80 % del presupuesto de entrada
  const SUMMARY_MAX_CHARS = 9000;
  // Resumen frecuente: además del 80 % de la ventana, se resume en cuanto lo aún sin resumir supera ~5 000 tokens o 12 mensajes.
  // Así cada petición arrastra un resumen corto en vez de todo el historial (menos tokens) y la ventana grande del modelo no retrasa el resumen.
  const SOFT_TOKENS = 5000;
  const SOFT_MESSAGES = 12;
  const inflight = {};

  const WINDOWS = [
    [/gemini/i, 1000000], [/gpt-4\.1/i, 1000000], [/gpt-5/i, 400000], [/gpt-4o|gpt-4-turbo|o1|o3|o4|chatgpt-4o/i, 128000],
    [/gpt-3\.5/i, 16000], [/gpt-4(?!\.|o)/i, 8000], [/claude/i, 200000], [/llama-?(3\.[123]|4)|llama3\.[123]/i, 128000],
    [/llama-?3|llama-?2|llama3/i, 8192], [/mistral-(large|medium|small|nemo)|codestral|ministral/i, 128000], [/mixtral|mistral/i, 32000],
    [/deepseek/i, 64000], [/qwen3|qwen-?2\.5-(turbo|plus)/i, 128000], [/qwen/i, 32000], [/grok/i, 128000], [/sonar/i, 128000],
    [/nemotron|lfm|gemma/i, 32000], [/kimi|moonshot/i, 128000], [/command-r/i, 128000]
  ];
  const DEFAULT_WINDOW = 32000;

  const est = (text) => Math.ceil(String(text || '').length / CHARS_PER_TOKEN);

  function msgTokens(m) {
    let n = 6 + est(m.content);
    (m.steps || []).forEach((s) => { n += est(s.reasoning); (s.tools || []).forEach((t) => { n += est(t.input) + est(t.output) + 8; }); });
    (m.attachments || []).forEach((a) => {
      if (a.kind === 'text') n += est(a.text);
      else if (a.kind === 'image' && a.data) n += 850;
      else if (a.kind === 'pdf' && a.data) n += 2000;
    });
    return n;
  }

  function overrides() { try { return JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}') || {}; } catch (_) { return {}; } }
  function setWindowOverride(providerId, model, tokens) {
    const o = overrides(); const k = providerId + ':' + model;
    if (tokens > 0) o[k] = Math.round(tokens); else delete o[k];
    try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify(o)); } catch (_) { /* noop */ }
  }
  function contextWindow(providerId, model) {
    const o = overrides()[providerId + ':' + model];
    if (o > 0) return o;
    for (const [re, w] of WINDOWS) if ((re as any).test(model || '')) return w;
    return DEFAULT_WINDOW;
  }
  /** Presupuesto de entrada (tokens) = ventana − salida reservada − margen. */
  function inputBudget(providerId, model, maxOut) {
    const w = contextWindow(providerId, model);
    const out = Math.min(maxOut || 4096, Math.floor(w * 0.25));
    return Math.max(1500, w - out - 500);
  }

  /* ---------- almacenamiento privado ---------- */
  function getSummary(chatId) {
    try { const v = JSON.parse(localStorage.getItem(KEY + chatId) || 'null'); return v && typeof v.text === 'string' ? v : null; } catch (_) { return null; }
  }
  function setSummary(chatId, v) { try { localStorage.setItem(KEY + chatId, JSON.stringify(v)); } catch (_) { /* cuota */ } }
  function clearSummary(chatId) { try { localStorage.removeItem(KEY + chatId); } catch (_) { /* noop */ } }

  /** Valida el resumen contra el chat actual (si se editó/borró algo anterior al corte, se descarta). */
  function view(chat) {
    const sm = getSummary(chat.id);
    if (!sm) return { summary: null, msgs: chat.messages, cut: -1 };
    const idx = chat.messages.findIndex((m) => m.id === sm.upToId);
    if (idx < 0 || idx !== sm.upToIdx) { clearSummary(chat.id); return { summary: null, msgs: chat.messages, cut: -1 }; }
    return { summary: sm.text, msgs: chat.messages.slice(idx + 1), cut: idx };
  }

  function estimateInput(chat, system, list) {
    const v = view({ id: chat.id, messages: list || chat.messages });
    let n = est(system) + (v.summary ? est(v.summary) + 20 : 0);
    let usage = 0;
    for (let i = v.msgs.length - 1; i >= 0; i--) {
      const m = v.msgs[i];
      if (m.role === 'assistant' && m.usage && m.usage.in) { usage = m.usage.in + (m.usage.out || 0); n = Math.max(n, 0); const tail = v.msgs.slice(i + 1).reduce((a, x) => a + msgTokens(x), 0); return Math.max(usage + tail, v.msgs.reduce((a, x) => a + msgTokens(x), est(system) + (v.summary ? est(v.summary) : 0)) * 0.9); }
    }
    return v.msgs.reduce((a, m) => a + msgTokens(m), n);
  }

  function needsSummary(chat, system, list, providerId, model, maxOut) {
    if (estimateInput(chat, system, list) >= TRIGGER * inputBudget(providerId, model, maxOut)) return true;
    const v = view({ id: chat.id, messages: list || chat.messages });
    const answered = v.msgs.filter((m) => m.role === 'assistant' && m.content).length;
    if (answered < 2) return false; // hace falta algo que resumir además del último intercambio
    const live = v.msgs.reduce((a, m) => a + msgTokens(m), 0);
    return live >= SOFT_TOKENS || v.msgs.length >= SOFT_MESSAGES;
  }

  /** Mensajes a enviar (ya sin lo resumido) con el resumen antepuesto al primer mensaje de usuario. */
  function apply(chat, list, toApi, keep) {
    const v = view({ id: chat.id, messages: list });
    let src = v.msgs.filter((m) => m.role === 'user' || m.content);
    if (keep && src.length > keep) src = src.slice(-keep);
    const msgs = src.flatMap((m) => [].concat(toApi(m)));
    if (v.summary) {
      const i = msgs.findIndex((m) => m.role === 'user');
      if (i >= 0) msgs[i] = Object.assign({}, msgs[i], { text: '<internal_summary>\n' + v.summary + '\n</internal_summary>\n\n' + (msgs[i].text || '') });
    }
    return { messages: msgs, hasSummary: !!v.summary };
  }

  const SUMMARY_SYSTEM = [
    'You are an internal summarizer for a chat application. Your output is for INTERNAL USE ONLY: it will never be shown to the user and it will be given back to an AI model as private memory.',
    'Write a dense, faithful summary of the conversation below so the conversation can continue without the original messages.',
    'Include: the user goals and open tasks, key facts, names, numbers, dates, decisions taken, constraints and preferences (language, tone, format), essential code/data (short), and unresolved questions.',
    'If a previous summary is provided, merge it with the new messages into ONE updated summary.',
    'Write in the main language of the conversation. Plain text only (no JSON, no markdown headings, no preface, no closing remarks). Maximum about 450 words.'
  ].join('\n');

  function transcript(prev, msgs, budgetChars) {
    const lines = msgs.map((m) => {
      const att = (m.attachments || []).map((a) => '[' + (a.name || 'file') + ']').join(' ');
      return (m.role === 'user' ? 'USER' : 'ASSISTANT') + ': ' + (att ? att + ' ' : '') + String(m.content || '');
    });
    const fixed = (prev ? prev.length + 60 : 0) + 200;
    const room = Math.max(4000, budgetChars - fixed);
    const per = Math.max(600, Math.floor(room / Math.max(1, lines.length)));
    const body = lines.map((l) => (l.length > per ? l.slice(0, Math.floor(per * 0.6)) + ' […] ' + l.slice(-Math.floor(per * 0.35)) : l)).join('\n\n');
    return (prev ? 'PREVIOUS SUMMARY:\n' + prev + '\n\n' : '') + 'NEW MESSAGES TO INCORPORATE:\n' + body;
  }

  /**
   * Genera y guarda el resumen. `call({system, text, maxTokens})` debe devolver el texto del modelo.
   * `list` = mensajes del chat a considerar; se resume hasta el último mensaje del asistente (inclusive).
   */
  async function summarize(chat, list, providerId, model, call) {
    if (inflight[chat.id]) return inflight[chat.id];
    const p = (async () => {
      const v = view({ id: chat.id, messages: list });
      let last = -1;
      for (let i = v.msgs.length - 1; i >= 0; i--) if (v.msgs[i].role === 'assistant' && v.msgs[i].content) { last = i; break; }
      if (last < 1) return false;
      const todo = v.msgs.slice(0, last + 1);
      const budgetChars = Math.floor(inputBudget(providerId, model, 1500) * 0.6 * CHARS_PER_TOKEN);
      let text = '';
      try { text = String(await call({ system: SUMMARY_SYSTEM, text: transcript(v.summary, todo, budgetChars), maxTokens: 1500 }) || '').trim(); } catch (_) { return false; }
      if (text.length < 20) return false;
      const upToMsg = todo[todo.length - 1];
      const upToIdx = list.findIndex((m) => m.id === upToMsg.id);
      if (upToIdx < 0) return false;
      setSummary(chat.id, { text: text.slice(0, SUMMARY_MAX_CHARS), upToId: upToMsg.id, upToIdx: upToIdx, ts: Date.now() });
      return true;
    })();
    inflight[chat.id] = p;
    try { return await p; } finally { delete inflight[chat.id]; }
  }

  window.LPContext = { est, msgTokens, contextWindow, inputBudget, setWindowOverride, getSummary, clearSummary, view, estimateInput, needsSummary, apply, summarize };
})();
