/**
 * Launchpad — Visualización matemática propia (sin dependencias, compatible con CSP script-src 'self').
 * Convierte LaTeX básico a HTML/CSS: fracciones, raíces, potencias, subíndices, sumatorios, integrales,
 * límites, matrices, letras griegas, operadores y texto. Detecta $…$, $$…$$, \(…\), \[…\] y también
 * operaciones sueltas escritas en una línea (p. ej. «2 + 2 = 4» o «sqrt(16) = 4»).
 * Todo el HTML emitido sale de este parser con el texto escapado. Expuesto como window.LPMath y CommonJS.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPMath = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω' };
  const BIN = { pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆', circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', cup: '∪', cap: '∩', wedge: '∧', vee: '∨', setminus: '∖' };
  const REL = { leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', ll: '≪', gg: '≫', in: '∈', notin: '∉', ni: '∋', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⟹', iff: '⟺', mapsto: '↦', perp: '⊥', parallel: '∥', mid: '∣' };
  const SYM = { infty: '∞', partial: '∂', nabla: '∇', forall: '∀', exists: '∃', emptyset: '∅', varnothing: '∅', neg: '¬', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', dots: '…', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', angle: '∠', degree: '°', prime: '′', therefore: '∴', because: '∵', aleph: 'ℵ', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}', '{': '{', '}': '}', '%': '%', '$': '$', '&': '&', '#': '#', '_': '_', '|': '‖' };
  const FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'gcd', 'lcm', 'mod', 'arg', 'deg', 'ker', 'Pr', 'sgn', 'abs']);
  const BIGOPS = { sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', bigcup: '⋃', bigcap: '⋂' };
  const BB = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', E: '𝔼' };
  const ENVS = { matrix: ['', ''], pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', ''], aligned: ['', ''], align: ['', ''], array: ['', ''], gathered: ['', ''], split: ['', ''] };

  function tokenize(src) {
    const t = []; let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') {
        const m = /^\\([a-zA-Z]+)/.exec(src.slice(i));
        if (m) { t.push({ k: 'cmd', v: m[1] }); i += m[0].length; }
        else { t.push({ k: 'cmd', v: src[i + 1] || '' }); i += 2; }
      } else if (c === '{' || c === '}' || c === '^' || c === '_' || c === '&') { t.push({ k: c }); i++; }
      else if (/\s/.test(c)) { i++; }
      else { t.push({ k: 'ch', v: c }); i++; }
    }
    return t;
  }

  function Parser(src) { this.t = tokenize(src); this.p = 0; this.depth = 0; }
  const P = Parser.prototype;
  P.peek = function () { return this.t[this.p]; };
  P.next = function () { return this.t[this.p++]; };

  P.parseSeq = function (stop) { // stop: función(token) que indica fin (sin consumir)
    if (++this.depth > 40) throw new Error('profundidad');
    const out = [];
    while (this.p < this.t.length) {
      const tk = this.peek();
      if (stop && stop(tk)) break;
      if (tk.k === '}') { this.p++; continue; }
      out.push(this.parseScripts());
    }
    this.depth--;
    return out.join('');
  };

  P.group = function () { // lee {…} o un único atomo
    const tk = this.peek();
    if (!tk) return '';
    if (tk.k === '{') { this.p++; const s = this.parseSeq((x) => x.k === '}'); if (this.peek() && this.peek().k === '}') this.p++; return s; }
    return this.atom();
  };

  P.rawGroup = function () { // texto crudo dentro de {…}
    const tk = this.peek(); let s = '';
    if (!tk || tk.k !== '{') { const a = this.next(); return a ? (a.v || '') : ''; }
    this.p++; let d = 1;
    while (this.p < this.t.length) {
      const x = this.next();
      if (x.k === '{') d++; else if (x.k === '}') { if (--d === 0) break; }
      s += x.k === 'ch' || x.k === 'cmd' ? (x.k === 'cmd' && x.v === ' ' ? ' ' : (x.v || '')) + (x.k === 'cmd' && x.v.length > 1 ? ' ' : '') : '';
      if (x.k === 'ch' && x.v === ' ') s += ' ';
    }
    return s;
  };

  P.parseScripts = function () {
    let base = this.atom(); let sub = null; let sup = null; let isOp = this.lastOp; this.lastOp = null;
    for (;;) {
      const tk = this.peek();
      if (tk && tk.k === '^' && sup === null) { this.p++; sup = this.group(); }
      else if (tk && tk.k === '_' && sub === null) { this.p++; sub = this.group(); }
      else break;
    }
    if (sub === null && sup === null) return base;
    if (isOp && isOp.limits) {
      return '<span class="mx-limits"><span class="mx-lim-top">' + (sup || '') + '</span><span class="mx-lim-main">' + base + '</span><span class="mx-lim-bot">' + (sub || '') + '</span></span>';
    }
    if (sub !== null && sup !== null) return base + '<span class="mx-ss"><span class="mx-sup">' + sup + '</span><span class="mx-sub">' + sub + '</span></span>';
    return base + (sup !== null ? '<span class="mx-sup">' + sup + '</span>' : '<span class="mx-sub">' + sub + '</span>');
  };

  P.atom = function () {
    const tk = this.next();
    if (!tk) return '';
    if (tk.k === '{') { const s = this.parseSeq((x) => x.k === '}'); if (this.peek() && this.peek().k === '}') this.p++; return '<span class="mx-g">' + s + '</span>'; }
    if (tk.k === '&') return '<span class="mx-amp"></span>';
    if (tk.k === '^' || tk.k === '_') return '';
    if (tk.k === 'ch') return this.char(tk.v);
    return this.command(tk.v);
  };

  P.char = function (c) {
    if (/[0-9]/.test(c)) return '<span class="mx-n">' + c + '</span>';
    if (/[A-Za-z]/.test(c)) return '<i>' + c + '</i>';
    if (/[+\-−=<>]/.test(c)) return '<span class="mx-bin">' + (c === '-' ? '−' : esc(c)) + '</span>';
    if (c === '*') return '<span class="mx-bin">∗</span>';
    if (c === ',' || c === ';') return '<span class="mx-pu">' + c + '</span>';
    if (c === '/') return '<span class="mx-n">/</span>';
    if (c === '!' || c === '(' || c === ')' || c === '[' || c === ']' || c === '|' || c === '.' || c === ':' || c === "'") return '<span class="mx-n">' + (c === "'" ? '′' : esc(c)) + '</span>';
    return '<span class="mx-n">' + esc(c) + '</span>';
  };

  P.command = function (name) {
    if (GREEK[name]) return '<i>' + GREEK[name] + '</i>';
    if (BIN[name]) return '<span class="mx-bin">' + BIN[name] + '</span>';
    if (REL[name]) return '<span class="mx-bin">' + REL[name] + '</span>';
    if (SYM[name] !== undefined) return '<span class="mx-n">' + esc(SYM[name]) + '</span>';
    if (BIGOPS[name]) { this.lastOp = { limits: name === 'sum' || name === 'prod' || name === 'coprod' || name === 'bigcup' || name === 'bigcap' }; return '<span class="mx-big">' + BIGOPS[name] + '</span>'; }
    if (FUNCS.has(name)) { if (name === 'lim' || name === 'max' || name === 'min' || name === 'sup' || name === 'inf') this.lastOp = { limits: true }; return '<span class="mx-fn">' + name + '</span>'; }
    switch (name) {
      case 'frac': case 'dfrac': case 'tfrac': { const a = this.group(); const b = this.group(); return '<span class="mx-frac"><span class="mx-num">' + a + '</span><span class="mx-den">' + b + '</span></span>'; }
      case 'binom': { const a = this.group(); const b = this.group(); return '<span class="mx-delim">(</span><span class="mx-frac mx-binom"><span class="mx-num">' + a + '</span><span class="mx-den">' + b + '</span></span><span class="mx-delim">)</span>'; }
      case 'sqrt': {
        let idx = '';
        if (this.peek() && this.peek().k === 'ch' && this.peek().v === '[') { this.p++; idx = this.parseSeq((x) => x.k === 'ch' && x.v === ']'); this.p++; }
        const body = this.group();
        return '<span class="mx-sqrt">' + (idx ? '<span class="mx-index">' + idx + '</span>' : '') + '<span class="mx-rad">√</span><span class="mx-rad-body">' + body + '</span></span>';
      }
      case 'text': case 'mathrm': case 'textrm': case 'mbox': case 'operatorname': case 'mathit': case 'textit': {
        const raw = this.rawGroup();
        return '<span class="mx-txt' + (name === 'mathit' || name === 'textit' ? ' mx-it' : '') + '">' + esc(raw).replace(/ /g, '&nbsp;') + '</span>';
      }
      case 'textbf': case 'mathbf': case 'boldsymbol': case 'bm': return '<b class="mx-b">' + this.group() + '</b>';
      case 'mathbb': { const r = this.rawGroup(); return '<span class="mx-n">' + (BB[r] || esc(r)) + '</span>'; }
      case 'mathcal': case 'mathscr': case 'mathfrak': return '<i class="mx-cal">' + this.group() + '</i>';
      case 'hat': case 'widehat': return '<span class="mx-acc" data-a="^">' + this.group() + '</span>';
      case 'bar': case 'overline': return '<span class="mx-over">' + this.group() + '</span>';
      case 'vec': case 'overrightarrow': return '<span class="mx-acc" data-a="→">' + this.group() + '</span>';
      case 'dot': return '<span class="mx-acc" data-a="˙">' + this.group() + '</span>';
      case 'tilde': case 'widetilde': return '<span class="mx-acc" data-a="~">' + this.group() + '</span>';
      case 'underline': return '<span class="mx-under">' + this.group() + '</span>';
      case 'left': case 'right': { const d = this.next(); let ch = d ? (d.k === 'cmd' ? (SYM[d.v] !== undefined ? SYM[d.v] : (d.v === '|' ? '‖' : '')) : (d.v || '')) : ''; if (ch === '.') ch = ''; return ch ? '<span class="mx-delim">' + esc(ch) + '</span>' : ''; }
      case 'big': case 'Big': case 'bigg': case 'Bigg': case 'displaystyle': case 'textstyle': case 'limits': case 'nolimits': return '';
      case ',': case ':': case ';': case 'thinspace': return '<span class="mx-sp1"></span>';
      case ' ': case 'space': return '<span class="mx-sp2"></span>';
      case 'quad': return '<span class="mx-sp3"></span>';
      case 'qquad': return '<span class="mx-sp4"></span>';
      case '!': return '';
      case '\\': case 'newline': return '<br class="mx-br">';
      case 'begin': return this.env();
      case 'end': this.rawGroup(); return '';
      case 'to': return '<span class="mx-bin">→</span>';
      default: return '<span class="mx-n">' + esc(name.length > 1 ? name : name) + '</span>';
    }
  };

  P.env = function () {
    const name = this.rawGroup().trim();
    if (name === 'array') { if (this.peek() && this.peek().k === '{') this.rawGroup(); }
    // recoge hasta \end{name}
    const rows = [[]]; let cell = []; const depthStart = this.p; let guard = 0;
    for (;;) {
      if (++guard > 5000 || this.p >= this.t.length) break;
      const tk = this.peek();
      if (tk.k === 'cmd' && tk.v === 'end') { this.p++; this.rawGroup(); break; }
      if (tk.k === '&') { this.p++; rows[rows.length - 1].push(cell.join('')); cell = []; continue; }
      if (tk.k === 'cmd' && tk.v === '\\') { this.p++; rows[rows.length - 1].push(cell.join('')); cell = []; rows.push([]); continue; }
      cell.push(this.parseScripts());
    }
    if (cell.length || !rows[rows.length - 1].length) rows[rows.length - 1].push(cell.join(''));
    if (!rows[rows.length - 1].length || (rows[rows.length - 1].length === 1 && !rows[rows.length - 1][0])) rows.pop();
    const d = ENVS[name] || ['', ''];
    const align = /align|aligned|split/.test(name) ? ' mx-aligned' : (name === 'cases' ? ' mx-cases' : '');
    const tbl = '<span class="mx-mat' + align + '"><table>' + rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</table></span>';
    return (d[0] ? '<span class="mx-delim mx-tall">' + esc(d[0]) + '</span>' : '') + tbl + (d[1] ? '<span class="mx-delim mx-tall">' + esc(d[1]) + '</span>' : '');
  };

  function render(tex, display) {
    try {
      const html = new Parser(String(tex)).parseSeq(null);
      return '<span class="mx' + (display ? ' mx-display' : '') + '" role="math" aria-label="' + esc(String(tex).trim().slice(0, 300)) + '">' + html + '</span>';
    } catch (_) {
      return '<code class="mx-raw">' + esc(tex) + '</code>';
    }
  }

  /* ---------------- Detección de operaciones sueltas ---------------- */
  const PLAIN_ALLOWED = /^[0-9A-Za-z\s()\[\]{}+\-−*/×÷·^=<>≤≥≠≈.,√π²³∞%!]+$/;
  const WORDS_OK = new Set(['sqrt', 'sin', 'cos', 'tan', 'log', 'ln', 'pi', 'exp', 'abs', 'lim', 'cbrt']);

  function matchParen(s, i) { let d = 0; for (let k = i; k < s.length; k++) { if (s[k] === '(') d++; else if (s[k] === ')') { if (--d === 0) return k; } } return -1; }

  function plainToTex(line) {
    let s = line.trim().replace(/−/g, '-').replace(/²/g, '^2').replace(/³/g, '^3').replace(/×/g, ' \\times ').replace(/÷/g, ' \\div ').replace(/·/g, ' \\cdot ').replace(/≤/g, ' \\leq ').replace(/≥/g, ' \\geq ').replace(/≠/g, ' \\neq ').replace(/≈/g, ' \\approx ').replace(/π/g, ' \\pi ').replace(/∞/g, ' \\infty ');
    s = s.replace(/<=/g, ' \\leq ').replace(/>=/g, ' \\geq ').replace(/!=/g, ' \\neq ').replace(/\*/g, ' \\cdot ');
    s = s.replace(/\bpi\b/g, '\\pi ').replace(/√\s*\(/g, 'sqrt(').replace(/√\s*([0-9A-Za-z.]+)/g, 'sqrt($1)');
    for (let guard = 0; guard < 20; guard++) { // sqrt(...) / cbrt(...)
      const m = /\b(sqrt|cbrt)\(/.exec(s); if (!m) break;
      const open = m.index + m[0].length - 1; const close = matchParen(s, open); if (close < 0) break;
      const inner = s.slice(open + 1, close);
      s = s.slice(0, m.index) + (m[1] === 'sqrt' ? '\\sqrt{' + inner + '}' : '\\sqrt[3]{' + inner + '}') + s.slice(close + 1);
    }
    s = s.replace(/\b(sin|cos|tan|log|ln|exp|lim)\b/g, '\\$1 ');
    // fracciones simples a/b entre numeros, letras o parentesis sin anidar
    const tok = '(?:\\d+(?:\\.\\d+)?|[A-Za-z]|\\([^()]*\\))';
    s = s.replace(new RegExp('(' + tok + '(?:\\^' + tok + ')?)\\s*/\\s*(' + tok + '(?:\\^' + tok + ')?)', 'g'), (m, a, b) => '\\frac{' + a.replace(/^\((.*)\)$/, '$1') + '}{' + b.replace(/^\((.*)\)$/, '$1') + '}');
    s = s.replace(/\^\(([^()]*)\)/g, '^{$1}');
    return s;
  }

  function looksLikePlainMath(line) {
    const t = line.trim();
    if (t.length < 3 || t.length > 110) return false;
    if (!PLAIN_ALLOWED.test(t)) return false;
    if (/^[-*+>#]\s/.test(t) || /^\d+[.)]\s/.test(t)) return false;
    if (/==|\.\.\.|[.,;:]$/.test(t) && !/[0-9)]$/.test(t.replace(/[.,;:]$/, ''))) return false;
    if (/[.,]$/.test(t)) return false;
    if (!/[=≈≤≥<>]/.test(t) && !/(sqrt|√)/.test(t)) return false;
    if (!/[0-9]/.test(t) && !/[+\-*/^×÷]/.test(t)) return false;
    const words = t.match(/[A-Za-z]{2,}/g) || [];
    if (words.some((w) => !WORDS_OK.has(w.toLowerCase()) && !/^[a-z]{2}$/.test(w))) return false;
    if (words.filter((w) => /^[a-z]{2}$/.test(w) && !WORDS_OK.has(w)).length) return false; // dos letras: probablemente palabra
    return /[0-9)\]A-Za-z]/.test(t);
  }

  /**
   * Sustituye las formulas del texto por marcadores y devuelve { text, restore(html) }.
   * Uso: const p = LPMath.extract(md); html = p.restore(renderMarkdown(p.text));
   */
  function extract(text, opts) {
    opts = opts || {};
    const store = [];
    const put = (html, display) => {
      store.push({ html, display });
      const tok = 'LPMX' + (store.length - 1) + 'XPML';
      return display ? '\n\n' + tok + '\n\n' : tok;
    };
    const parts = String(text == null ? '' : text).split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g);
    for (let i = 0; i < parts.length; i += 2) { // posiciones pares = fuera de codigo
      let s = parts[i];
      s = s.replace(/\$\$([\s\S]+?)\$\$/g, (m, x) => put(render(x.trim(), true), true));
      s = s.replace(/\\\[([\s\S]+?)\\\]/g, (m, x) => put(render(x.trim(), true), true));
      s = s.replace(/\\\(([\s\S]+?)\\\)/g, (m, x) => put(render(x.trim(), false), false));
      s = s.replace(/(^|[^\\$\w])\$(?![\s$])((?:[^$\n\\]|\\.)+?)(?<![\s\\])\$(?![\d\w$])/g, (m, pre, x) => pre + put(render(x, false), false));
      if (opts.plain !== false) {
        s = s.split('\n').map((ln) => (looksLikePlainMath(ln) && !/LPMX\d+XPML/.test(ln) ? put(render(plainToTex(ln), true), true) : ln)).join('\n');
      }
      parts[i] = s;
    }
    return {
      text: parts.join(''),
      count: store.length,
      restore(html) {
        let out = String(html);
        out = out.replace(/<p>\s*LPMX(\d+)XPML\s*<\/p>/g, (m, n) => (store[+n] ? '<div class="mx-block">' + store[+n].html + '</div>' : m));
        return out.replace(/LPMX(\d+)XPML/g, (m, n) => (store[+n] ? store[+n].html : m));
      }
    };
  }

  return { render, extract, plainToTex, looksLikePlainMath };
});
