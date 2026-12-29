/**
 * Launchpad — IAs: esfera de partículas del modo voz a pantalla completa.
 *   LPVoiceOrb.mount(container) → { setState(s), setLevel(0..1), dissolve() → Promise, destroy() }
 * Estados: 'idle' | 'listening' | 'thinking' | 'speaking'. La esfera solo REFLEJA el estado: no sabe nada de reconocimiento,
 * síntesis ni del chat (eso vive en ai-voicechat.js). Canvas 2D, sin dependencias.
 *
 * Técnica (referencia: docs/referencias/db-thinking-sphere.webm): N puntos sobre una retícula de Fibonacci (espiral),
 * desplazados radialmente con ruido Perlin 3D que evoluciona en el tiempo (la gota «respira»), girados y proyectados en
 * perspectiva. Cada punto tiene una posición de nube dispersa y una de esfera; «cohesión» las mezcla con retardo por punto,
 * de modo que la nube se condensa y la esfera se deshace sin cortes. Los cambios de estado solo cambian parámetros
 * objetivo que se interpolan, más un pequeño «soplo» que reorganiza las partículas.
 * El azul sale de la variable CSS --voice-blue del contenedor.
 */
(function () {
  'use strict';

  /* ---------- utilidades puras (también se prueban desde tests/voice-orb.test.js) ---------- */
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (t) => t * t * (3 - 2 * t);

  // Ruido de Perlin 3D (versión mejorada de Ken Perlin, dominio público) con tabla de permutación fija → determinista.
  const perm = new Uint8Array(512);
  (function () {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    let s = 1337;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 255; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; const t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  })();
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  function grad(h, x, y, z) {
    h &= 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
    return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
  }
  function noise3(x, y, z) {
    const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
    const X = fx & 255, Y = fy & 255, Z = fz & 255;
    x -= fx; y -= fy; z -= fz;
    const u = fade(x), v = fade(y), w = fade(z);
    const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z;
    const B = perm[X + 1] + Y, BA = perm[B] + Z, BB = perm[B + 1] + Z;
    return lerp(
      lerp(lerp(grad(perm[AA], x, y, z), grad(perm[BA], x - 1, y, z), u), lerp(grad(perm[AB], x, y - 1, z), grad(perm[BB], x - 1, y - 1, z), u), v),
      lerp(lerp(grad(perm[AA + 1], x, y, z - 1), grad(perm[BA + 1], x - 1, y, z - 1), u), lerp(grad(perm[AB + 1], x, y - 1, z - 1), grad(perm[BB + 1], x - 1, y - 1, z - 1), u), v),
      w);
  }

  /** Retícula de Fibonacci: n vectores unitarios (x,y,z) repartidos en espiral sobre la esfera. */
  function fibSphere(n, out?) {
    const a = out || new Float32Array(n * 3);
    const ga = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - 2 * (i + 0.5) / n;
      const r = Math.sqrt(1 - y * y);
      const th = ga * i;
      a[i * 3] = Math.cos(th) * r; a[i * 3 + 1] = y; a[i * 3 + 2] = Math.sin(th) * r;
    }
    return a;
  }

  /** Lee «#rgb», «#rrggbb» o «rgb(r,g,b)»; si no se entiende, devuelve el azul por defecto. */
  const DEFAULT_BLUE = [61, 139, 255];
  function parseColor(v) {
    v = String(v || '').trim();
    let m = /^#([0-9a-f]{3})$/i.exec(v);
    if (m) return m[1].split('').map((c) => parseInt(c + c, 16));
    m = /^#([0-9a-f]{6})$/i.exec(v);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    m = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i.exec(v);
    if (m) return [+m[1], +m[2], +m[3]].map((c) => clamp(c, 0, 255));
    return DEFAULT_BLUE.slice();
  }

  /**
   * Parámetros objetivo por estado. radius = fracción del lado menor de la pantalla; amp = deformación orgánica;
   * speed = velocidad del ruido; spin = giro (rad/s); blue 0=blanco … 1=azul; alpha/size = opacidad y tamaño de los puntos;
   * breathe = respiración lenta; lvlAmp/lvlRad = cuánto reacciona la deformación/el radio al nivel (0..1).
   */
  const STATES = {
    idle:      { radius: 0.15, amp: 0.045, speed: 0.22, spin: 0.08, blue: 1, alpha: 0.5,  size: 0.85, breathe: 0.035, lvlAmp: 0,    lvlRad: 0 },
    listening: { radius: 0.19, amp: 0.07,  speed: 0.2,  spin: 0.07, blue: 1, alpha: 0.7,  size: 0.95, breathe: 0.04,  lvlAmp: 0.25, lvlRad: 0.03 },
    thinking:  { radius: 0.29, amp: 0.2,   speed: 0.45, spin: 0.34, blue: 0, alpha: 1,    size: 0.8,  breathe: 0,     lvlAmp: 0,    lvlRad: 0 },
    speaking:  { radius: 0.29, amp: 0.1,   speed: 0.16, spin: 0.07,  blue: 1, alpha: 1,   size: 0.95, breathe: 0.012, lvlAmp: 0.6,  lvlRad: 0.08 },
  };
  const KEYS = ['radius', 'amp', 'speed', 'spin', 'blue', 'alpha', 'size', 'breathe', 'lvlAmp', 'lvlRad'];

  /** Número de puntos tras medir el FPS: baja un 25 % (mínimo 900) si lleva tiempo por debajo del umbral. */
  const MIN_POINTS = 900;
  function nextCount(n, slowSeconds) { return slowSeconds > 1.2 ? Math.max(MIN_POINTS, Math.floor(n * 0.75)) : n; }
  function initialCount(w, h, memory) {
    const small = Math.min(w, h) < 520 || (memory && memory <= 4);
    return small ? 2400 : 4000;
  }

  /* ---------- montaje ---------- */
  function mount(container, opts) {
    opts = opts || {};
    const cvs = document.createElement('canvas');
    cvs.setAttribute('aria-hidden', 'true');
    cvs.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(cvs);
    const ctx = cvs.getContext('2d');
    const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    let reduced = !!(mq && mq.matches);
    const onMq = () => { reduced = !!(mq && mq.matches); wake(); };
    if (mq && mq.addEventListener) mq.addEventListener('change', onMq);

    let W = 0, H = 0, dpr = 1;
    let N = opts.points || initialCount(container.clientWidth || 800, container.clientHeight || 600, (navigator as any).deviceMemory);
    let sph, cloud, delay, rnd, px, py, pr, pb;
    function build(n) {
      N = n;
      sph = fibSphere(n);
      cloud = new Float32Array(n * 3); delay = new Float32Array(n); rnd = new Float32Array(n);
      px = new Float32Array(n); py = new Float32Array(n); pr = new Float32Array(n); pb = new Uint8Array(n);
      let s = 7;
      const r = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
      for (let i = 0; i < n; i++) {
        // dirección al azar y radio con sesgo hacia el exterior: nube más densa en el borde que en el centro
        const u = r() * 2 - 1, th = r() * Math.PI * 2, q = Math.sqrt(1 - u * u), rad = 0.35 + 1.05 * Math.cbrt(r());
        cloud[i * 3] = Math.cos(th) * q * rad; cloud[i * 3 + 1] = u * rad; cloud[i * 3 + 2] = Math.sin(th) * q * rad;
        delay[i] = r(); rnd[i] = r();
      }
    }
    build(N);

    const cur = Object.assign({}, STATES.thinking); // empieza como «pensando» y se ajusta enseguida al estado pedido
    let target = STATES.listening, state = 'listening';
    for (const k of KEYS) cur[k] = target[k];
    let level = 0, levelTarget = 0, coh = reduced ? 1 : 0, cohTarget = 1, burst = 0, fadeAll = 1;
    let t = 0, ry = 0.6, rx = 0.3, last = 0, raf = 0, running = false, dead = false, dirty = true;
    let slow = 0, dissolving = null;
    let blue = parseColor(getComputedStyle(container).getPropertyValue('--voice-blue'));

    function resize() {
      W = container.clientWidth || 1; H = container.clientHeight || 1;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cvs.width = Math.round(W * dpr); cvs.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      wake();
    }
    let ro = null;
    if (window.ResizeObserver) { ro = new ResizeObserver(resize); ro.observe(container); } else window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);
    resize();

    function render(dt) {
      const k = 1 - Math.exp(-dt * 3.2);
      let moving = false;
      for (const key of KEYS) {
        const d = target[key] - cur[key];
        if (Math.abs(d) > 0.0005) moving = true;
        cur[key] += d * k;
      }
      const lk = 1 - Math.exp(-dt * (reduced ? 8 : levelTarget > level ? 1.7 : 0.9)); // muy suave: las ondas del habla se ven, no vibran (con movimiento reducido, sin suavizar)
      if (Math.abs(levelTarget - level) > 0.002) moving = true;
      level += (levelTarget - level) * lk;
      const ck = reduced ? 1 : 1 - Math.exp(-dt * 1.7);
      if (Math.abs(cohTarget - coh) > 0.002) moving = true; else coh = cohTarget;
      coh += (cohTarget - coh) * ck;
      burst = Math.max(0, burst - dt * 1.8);
      if (burst > 0) moving = true;

      const motion = reduced ? 0 : 1;
      t += dt * motion;
      ry += cur.spin * dt * motion;
      rx = 0.32 + 0.14 * Math.sin(t * 0.21) * motion;
      const cy_ = Math.cos(ry), sy_ = Math.sin(ry), cx_ = Math.cos(rx), sx_ = Math.sin(rx);

      const R = cur.radius * Math.min(W, H * 0.86) * (1 + cur.breathe * Math.sin(t * 1.5) + cur.lvlRad * level * (reduced ? 0.5 : 1));
      const amp = (cur.amp + cur.lvlAmp * level * 0.35) * (reduced ? 0.12 : 1);
      const sp = cur.speed * (1 + level * 0.1);
      const cx = W / 2, cy = H * 0.46, D = 3.4;
      const f1 = 1.15, f2 = 2.4;
      const tx = t * sp * 0.5, ty = t * sp * 0.37, tz = t * sp * 0.43;
      const wave = cur.lvlAmp * level;
      const cohK = coh;
      const dotBase = clamp(Math.min(W, H) * 0.0032, 0.8, 2.6) * cur.size;

      for (let i = 0; i < N; i++) {
        const i3 = i * 3, d = delay[i];
        let c = clamp((cohK - d * 0.55) / 0.45, 0, 1);
        c = smooth(c) * (1 - 0.45 * burst * (0.4 + 0.6 * d));
        let x, y, z;
        const nx = sph[i3], ny = sph[i3 + 1], nz = sph[i3 + 2];
        if (c > 0.001) {
          let n1 = noise3(nx * f1 + tx, ny * f1 + ty, nz * f1 - tz);
          n1 += 0.45 * noise3(nx * f2 - ty, ny * f2 + tz, nz * f2 + tx);
          const w = wave ? Math.sin(ny * 4 + nx * 1.5 - t * 2.4 * sp) * wave * 0.1 : 0;
          const disp = 1 + amp * n1 + w;
          const sxv = nx * disp, syv = ny * disp, szv = nz * disp;
          if (c >= 0.999) { x = sxv; y = syv; z = szv; } else {
            const ph = rnd[i] * 6.2832, dr = motion * 0.05;
            const qx = cloud[i3] + dr * Math.sin(t * 0.6 + ph), qy = cloud[i3 + 1] + dr * Math.sin(t * 0.5 + ph * 1.7), qz = cloud[i3 + 2] + dr * Math.sin(t * 0.7 + ph * 2.3);
            x = lerp(qx, sxv, c); y = lerp(qy, syv, c); z = lerp(qz, szv, c);
          }
        } else {
          const ph = rnd[i] * 6.2832, dr = motion * 0.05;
          x = cloud[i3] + dr * Math.sin(t * 0.6 + ph); y = cloud[i3 + 1] + dr * Math.sin(t * 0.5 + ph * 1.7); z = cloud[i3 + 2] + dr * Math.sin(t * 0.7 + ph * 2.3);
        }
        // giro (yaw sobre Y, luego pitch sobre X) y perspectiva
        const x1 = x * cy_ + z * sy_, z1 = -x * sy_ + z * cy_;
        const y2 = y * cx_ - z1 * sx_, z2 = y * sx_ + z1 * cx_;
        const s = D / (D - z2);
        px[i] = cx + x1 * R * s; py[i] = cy + y2 * R * s;
        const dep = clamp((z2 + 1.25) / 2.5, 0, 1);
        pb[i] = Math.min(5, (dep * 6) | 0);
        pr[i] = dotBase * s * (0.6 + 0.8 * dep) * (1 + (1 - c) * rnd[i] * 1.4);
      }

      ctx.clearRect(0, 0, W, H);
      const wb = cur.blue;
      const alphaAll = cur.alpha * fadeAll * (0.35 + 0.65 * Math.min(1, coh + 0.3));
      if (cur.blue > 0.5 && cur.lvlAmp > 0.2 && alphaAll > 0.05) { // resplandor tras la esfera al hablar
        const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.9);
        const ga = (0.1 + 0.22 * level) * alphaAll;
        g.addColorStop(0, 'rgba(' + blue[0] + ',' + blue[1] + ',' + blue[2] + ',' + ga.toFixed(3) + ')');
        g.addColorStop(1, 'rgba(' + blue[0] + ',' + blue[1] + ',' + blue[2] + ',0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      }
      for (let b = 0; b < 6; b++) {
        const dk = (b + 0.5) / 6;
        const light = (0.42 + 0.14 * wb) + (0.58 - 0.14 * wb) * dk;
        const hi = wb * dk * dk * 0.6; // en azul, los puntos del frente se aclaran hacia el blanco
        const r = Math.round(lerp(255, blue[0], wb) * light + 255 * hi * (1 - light) + hi * 40);
        const g = Math.round(lerp(255, blue[1], wb) * light + 255 * hi * (1 - light) + hi * 40);
        const bl = Math.round(lerp(255, blue[2], wb) * light + 255 * hi * (1 - light) + hi * 40);
        ctx.fillStyle = 'rgba(' + clamp(r, 0, 255) + ',' + clamp(g, 0, 255) + ',' + clamp(bl, 0, 255) + ',' + (alphaAll * (0.28 + 0.72 * dk)).toFixed(3) + ')';
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          if (pb[i] !== b) continue;
          ctx.moveTo(px[i] + pr[i], py[i]);
          ctx.arc(px[i], py[i], pr[i], 0, 6.2832);
        }
        ctx.fill();
      }
      return moving;
    }

    function frame(now) {
      raf = 0;
      if (dead || !running) return;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      const real = last ? (now - last) / 1000 : 0.016;
      last = now;
      const moving = render(dt);
      // degradación: si el FPS medio cae por debajo de ~38 de forma sostenida, menos puntos
      if (!reduced) {
        if (real > 1 / 38) slow += real; else slow = Math.max(0, slow - real * 2);
        const n2 = nextCount(N, slow);
        if (n2 !== N) { build(n2); slow = 0; }
      }
      if (reduced && !moving && !dirty) { running = false; return; } // casi estática: se duerme hasta el próximo cambio
      dirty = false;
      raf = requestAnimationFrame(frame);
    }
    function start() {
      if (dead || running || document.hidden) return;
      running = true; last = 0;
      raf = requestAnimationFrame(frame);
    }
    function stopLoop() { running = false; if (raf) { cancelAnimationFrame(raf); raf = 0; } }
    function wake() { dirty = true; start(); }
    const onVis = () => { if (document.hidden) stopLoop(); else wake(); };
    document.addEventListener('visibilitychange', onVis);
    start();

    function setState(s) {
      if (!STATES[s] || s === state) return;
      state = s; target = STATES[s];
      blue = parseColor(getComputedStyle(container).getPropertyValue('--voice-blue'));
      if (!reduced) burst = 1; // «soplo»: las partículas se reorganizan en vez de cambiar de golpe
      wake();
    }
    function setLevel(v) { levelTarget = clamp(+v || 0, 0, 1); wake(); }
    function dissolve() {
      if (dissolving) return dissolving;
      cohTarget = 0;
      if (reduced) { fadeAll = 0; wake(); dissolving = Promise.resolve(); return dissolving; }
      wake();
      dissolving = new Promise<void>((res) => {
        const t0 = performance.now();
        const poll = () => { if (dead || coh < 0.03 || performance.now() - t0 > 1100) res(); else setTimeout(poll, 40); };
        poll();
      });
      return dissolving;
    }
    function destroy() {
      if (dead) return;
      dead = true; stopLoop();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('orientationchange', resize);
      if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
      if (mq && mq.removeEventListener) mq.removeEventListener('change', onMq);
      cvs.remove();
    }
    return { setState: setState, setLevel: setLevel, dissolve: dissolve, destroy: destroy, get state() { return state; }, get points() { return N; },
      /** Solo lectura, para pruebas: posiciones en pantalla (px) de cada partícula en el último fotograma. */
      get _positions() { return { x: px, y: py, n: N }; } };
  }

  window.LPVoiceOrb = { mount: mount, _t: { noise3: noise3, fibSphere: fibSphere, parseColor: parseColor, STATES: STATES, nextCount: nextCount, initialCount: initialCount, MIN_POINTS: MIN_POINTS } };
})();
