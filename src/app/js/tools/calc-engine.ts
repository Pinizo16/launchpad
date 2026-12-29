/* Launchpad — motor de la calculadora científica (sin DOM ni eval; testeable con Node) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LPCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LEN = 300;
  const CONSTS = { pi: Math.PI, 'π': Math.PI, e: Math.E };
  const FUNC_ALIAS = { sen: 'sin', asen: 'asin', arcsin: 'asin', arccos: 'acos', arctan: 'atan', raiz: 'sqrt' };
  const FUNC_ARITY = {
    sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, sinh: 1, cosh: 1, tanh: 1,
    ln: 1, log: 1, log2: 1, exp: 1, sqrt: 1, cbrt: 1, abs: 1, nroot: 2,
  };
  const OP_CHARS = '+-*/^×÷−–';

  class CalcError extends Error {
    constructor(code) { super(code); (this as any).code = code; }
  }

  const isDigit = (c) => c >= '0' && c <= '9';
  const isLetter = (c) => /[a-zA-Z]/.test(c);

  // Evita artefactos binarios (0.1 + 0.2) manteniendo 12 cifras significativas
  function roundResult(n) {
    const r = Number(n.toPrecision(12));
    return Object.is(r, -0) ? 0 : r;
  }

  // Tokenizer: números, identificadores, operadores, paréntesis, separador de argumentos, % y !
  function tokenize(src) {
    const out = [];
    const stack = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\u00a0') { i++; continue; }
      const top = stack[stack.length - 1];
      const commaIsDecimal = (idx) => top !== 'f' && isDigit(src[idx - 1] || '') && isDigit(src[idx + 1] || '');
      if (isDigit(c) || c === '.') {
        let j = i;
        let seps = 0;
        while (j < src.length && (isDigit(src[j]) || src[j] === '.' || (src[j] === ',' && commaIsDecimal(j)))) {
          if (src[j] === '.' || src[j] === ',') seps++;
          j++;
        }
        const raw = src.slice(i, j).replace(',', '.');
        if (seps > 1 || raw === '.') throw new CalcError('syntax');
        out.push({ t: 'num', v: parseFloat(raw) });
        i = j;
        continue;
      }
      if (c === 'π') { out.push({ t: 'id', v: 'π' }); i++; continue; }
      if (isLetter(c)) {
        let j = i;
        while (j < src.length && isLetter(src[j])) j++;
        let word = src.slice(i, j).toLowerCase();
        if (word === 'log' && src[j] === '2') { word = 'log2'; j++; }
        out.push({ t: 'id', v: word });
        i = j;
        continue;
      }
      if (c === '(') {
        const prev = out[out.length - 1];
        const isFunc = !!prev && prev.t === 'id' && !(prev.v in CONSTS) && prev.v !== 'ans';
        stack.push(isFunc ? 'f' : 'g');
        out.push({ t: 'lp', f: isFunc });
        i++;
        continue;
      }
      if (c === ')') {
        if (!stack.length) throw new CalcError('syntax');
        stack.pop();
        out.push({ t: 'rp' });
        i++;
        continue;
      }
      if (c === ',' || c === ';') { out.push({ t: 'comma' }); i++; continue; }
      if (c === '%') { out.push({ t: 'pct' }); i++; continue; }
      if (c === '!') { out.push({ t: 'fact' }); i++; continue; }
      if (OP_CHARS.includes(c)) {
        const v = c === '×' ? '*' : c === '÷' ? '/' : (c === '−' || c === '–') ? '-' : c;
        out.push({ t: 'op', v });
        i++;
        continue;
      }
      throw new CalcError('syntax');
    }
    return out;
  }

  // ---- Matemáticas con control de dominio ----
  function factorial(x) {
    if (!Number.isInteger(x) || x < 0) throw new CalcError('domain');
    if (x > 170) throw new CalcError('overflow');
    let r = 1;
    for (let k = 2; k <= x; k++) r *= k;
    return r;
  }

  function power(a, b) {
    if (a === 0 && b < 0) throw new CalcError('div0');
    if (a < 0 && !Number.isInteger(b)) throw new CalcError('domain');
    const r = Math.pow(a, b);
    if (Number.isNaN(r)) throw new CalcError('domain');
    if (!Number.isFinite(r)) throw new CalcError('overflow');
    return r;
  }

  function snapTiny(r) { return Math.abs(r) < 1e-15 ? 0 : r; }

  // Trigonometría: en grados los múltiplos de 90° son exactos
  function trig(name, x, angle) {
    if (angle === 'deg') {
      const r = ((x % 360) + 360) % 360;
      if (name === 'sin') {
        if (r === 0 || r === 180) return 0;
        if (r === 90) return 1;
        if (r === 270) return -1;
      } else if (name === 'cos') {
        if (r === 90 || r === 270) return 0;
        if (r === 0) return 1;
        if (r === 180) return -1;
      } else {
        if (r === 90 || r === 270) throw new CalcError('domain');
        if (r === 0 || r === 180) return 0;
      }
      x = (r * Math.PI) / 180;
    }
    const v = Math[name](x);
    if (name === 'tan' && Math.abs(v) > 1e15) throw new CalcError('domain');
    return snapTiny(v);
  }

  function callFunc(name, args, angle) {
    const a = args[0];
    switch (name) {
      case 'sin': case 'cos': case 'tan': return trig(name, a, angle);
      case 'asin': case 'acos': {
        if (a < -1 - 1e-12 || a > 1 + 1e-12) throw new CalcError('domain');
        const v = Math[name](Math.max(-1, Math.min(1, a)));
        return angle === 'deg' ? (v * 180) / Math.PI : v;
      }
      case 'atan': return angle === 'deg' ? (Math.atan(a) * 180) / Math.PI : Math.atan(a);
      case 'sinh': return Math.sinh(a);
      case 'cosh': return Math.cosh(a);
      case 'tanh': return Math.tanh(a);
      case 'ln': if (a <= 0) throw new CalcError('domain'); return Math.log(a);
      case 'log': if (a <= 0) throw new CalcError('domain'); return Math.log10(a);
      case 'log2': if (a <= 0) throw new CalcError('domain'); return Math.log2(a);
      case 'exp': { const v = Math.exp(a); if (!Number.isFinite(v)) throw new CalcError('overflow'); return v; }
      case 'sqrt': if (a < 0) throw new CalcError('domain'); return Math.sqrt(a);
      case 'cbrt': return Math.cbrt(a);
      case 'abs': return Math.abs(a);
      case 'nroot': {
        const n = args[1];
        if (n === 0) throw new CalcError('domain');
        if (a < 0) {
          if (Number.isInteger(n) && Math.abs(n) % 2 === 1) return -power(-a, 1 / n);
          throw new CalcError('domain');
        }
        return power(a, 1 / n);
      }
      default: throw new CalcError('syntax');
    }
  }

  // Descenso recursivo: expr > term > unary > pow > postfix(% !) > primary
  function evaluate(input, opts) {
    const o = opts || {};
    const angle = o.angle === 'rad' ? 'rad' : 'deg';
    const ans = Number.isFinite(o.ans) ? o.ans : 0;
    try {
      const src = String(input == null ? '' : input);
      if (!src.trim()) return { ok: false, code: 'empty' };
      if (src.length > MAX_LEN) return { ok: false, code: 'toolong' };
      const tokens = tokenize(src);
      let p = 0;
      const peek = () => tokens[p];
      const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
      let depth = 0;

      function primary() {
        const tk = tokens[p];
        if (!tk) throw new CalcError('syntax');
        if (tk.t === 'num') { p++; return { v: tk.v, pct: false }; }
        if (tk.t === 'id') {
          p++;
          const nx = tokens[p];
          if (nx && nx.t === 'lp' && nx.f) {
            const name = FUNC_ALIAS[tk.v] || tk.v;
            if (!(name in FUNC_ARITY)) throw new CalcError('syntax');
            p++;
            const args = [];
            for (;;) {
              args.push(expr().v);
              if (peek() && peek().t === 'comma') { p++; continue; }
              break;
            }
            if (!peek() || peek().t !== 'rp') throw new CalcError('syntax');
            p++;
            if (args.length !== FUNC_ARITY[name]) throw new CalcError('syntax');
            return { v: callFunc(name, args, angle), pct: false };
          }
          if (tk.v === 'ans') return { v: ans, pct: false };
          if (tk.v in CONSTS) return { v: CONSTS[tk.v], pct: false };
          throw new CalcError('syntax');
        }
        if (tk.t === 'lp') {
          p++;
          const r = expr();
          if (!peek() || peek().t !== 'rp') throw new CalcError('syntax');
          p++;
          return { v: r.v, pct: false };
        }
        throw new CalcError('syntax');
      }
      function postfix() {
        let r = primary();
        for (;;) {
          if (peek() && peek().t === 'pct') { p++; r = { v: r.v / 100, pct: true }; }
          else if (peek() && peek().t === 'fact') { p++; r = { v: factorial(r.v), pct: false }; }
          else break;
        }
        return r;
      }
      function pow() {
        const base = postfix();
        if (isOp('^')) {
          p++;
          const ex = unary(); // asociativa por la derecha: 2^3^2 = 2^9
          return { v: power(base.v, ex.v), pct: false };
        }
        return base;
      }
      function unary() {
        if (++depth > 200) throw new CalcError('toolong');
        const tk = peek();
        let r;
        if (tk && tk.t === 'op' && (tk.v === '-' || tk.v === '+')) {
          p++;
          const x = unary();
          r = { v: tk.v === '-' ? -x.v : x.v, pct: x.pct };
        } else {
          r = pow();
        }
        depth--;
        return r;
      }
      function term() {
        let left = unary();
        for (;;) {
          const tk = peek();
          if (tk && tk.t === 'op' && (tk.v === '*' || tk.v === '/')) {
            p++;
            const right = unary();
            if (tk.v === '/') {
              if (right.v === 0) throw new CalcError('div0');
              left = { v: left.v / right.v, pct: false };
            } else {
              left = { v: left.v * right.v, pct: false };
            }
          } else if (tk && (tk.t === 'id' || tk.t === 'lp')) {
            // multiplicación implícita: 2π, 2(3), 3sin(30)
            const right = pow();
            left = { v: left.v * right.v, pct: false };
          } else break;
        }
        return left;
      }
      function expr() {
        let left = term();
        while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
          const op = tokens[p++].v;
          const right = term();
          // 200 + 10% = 220 (el % es relativo al operando izquierdo)
          const rv = right.pct ? left.v * right.v : right.v;
          left = { v: op === '+' ? left.v + rv : left.v - rv, pct: false };
        }
        return left;
      }

      const res = expr();
      if (p < tokens.length) throw new CalcError('syntax');
      if (!Number.isFinite(res.v)) throw new CalcError('overflow');
      return { ok: true, value: roundResult(res.v) };
    } catch (e) {
      if (e instanceof CalcError) return { ok: false, code: (e as any).code };
      return { ok: false, code: 'syntax' };
    }
  }

  function formatNumber(n, decimal) {
    if (!Number.isFinite(n)) return '';
    const dec = decimal === ',' ? ',' : '.';
    let s;
    const abs = Math.abs(n);
    if (n !== 0 && (abs >= 1e15 || abs < 1e-9)) {
      s = n.toExponential(6).replace(/\.?0+e/, 'e').replace('e+', 'e');
    } else {
      s = String(roundResult(n));
      if (s.includes('e')) s = n.toFixed(12).replace(/\.?0+$/, '');
    }
    return dec === ',' ? s.replace('.', ',') : s;
  }

  // Limpia lo que se escribe o pega: solo caracteres que el motor entiende
  function normalizeInput(text) {
    return String(text == null ? '' : text)
      .replace(/\*/g, '×')
      .replace(/\//g, '÷')
      .replace(/[–—]/g, '−')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[^0-9a-zA-Zπ+\-−×÷^()%!.,; ]/g, '')
      .slice(0, MAX_LEN);
  }

  // Quita operadores finales y cierra paréntesis para evaluar o previsualizar
  function completeExpr(expr) {
    let e = String(expr || '').replace(/\s+$/, '');
    while (e && (OP_CHARS.includes(e[e.length - 1]) || '(,; '.includes(e[e.length - 1]))) e = e.slice(0, -1);
    const open = e.split('(').length - e.split(')').length;
    return e + ')'.repeat(Math.max(0, open));
  }

  // Vista previa mientras se escribe: solo si la expresión es algo más que un número
  function previewOf(expr, opts) {
    const e = completeExpr(expr);
    if (!e || /^[-−+]?\d*[.,]?\d*$/.test(e.trim())) return null;
    const r = evaluate(e, opts);
    return r.ok ? r.value : null;
  }

  // Cambia el signo del último número de la expresión
  function toggleSign(expr) {
    const m = /(\d+\.?\d*|\.\d+)$/.exec(expr);
    if (!m) return expr === '' ? '-' : expr;
    const seg = m[0];
    const before = expr.slice(0, expr.length - seg.length);
    if (before === '') return '-' + seg;
    const c = before[before.length - 1];
    const prev = before[before.length - 2];
    const isMinus = c === '-' || c === '−';
    if (isMinus) {
      const unary = before.length === 1 || '+-−×÷*/^('.includes(prev);
      return unary ? before.slice(0, -1) + seg : before.slice(0, -1) + '+' + seg;
    }
    if (c === '+') return before.slice(0, -1) + '−' + seg;
    return before + '−' + seg;
  }

  return { evaluate, formatNumber, normalizeInput, completeExpr, previewOf, toggleSign, roundResult, MAX_LEN };
});
