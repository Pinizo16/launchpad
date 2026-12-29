/**
 * Launchpad brand loader + progress bar
 * Uses chevron stroke animation (light/dark) and optional gradient progress.
 */
(() => {
  const LOOP_MS = 1500;
  let raf = 0;
  let reduced = false;

  function isLight() {
    return document.body.classList.contains('theme-light')
      || document.documentElement.classList.contains('theme-light')
      || document.documentElement.dataset.theme === 'light';
  }

  function ensureDom() {
    let root = document.getElementById('lpLoader');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'lpLoader';
    root.className = 'lp-loader';
    root.hidden = true;
    root.setAttribute('aria-live', 'polite');
    root.setAttribute('aria-busy', 'false');
    root.innerHTML = `
      <div class="lp-loader-backdrop"></div>
      <div class="lp-loader-card">
        <div class="lp-loader-mark" aria-hidden="true">
          <svg id="lpLoaderSvg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img">
            <g id="lpGhost" fill="currentColor">
              <path d="M18 38 L32 14 L46 38 H36 L32 30 L28 38 H18Z" opacity="0.38"/>
              <circle id="lpDot" cx="32" cy="44" r="3.5" opacity="0.95"/>
            </g>
            <defs>
              <clipPath id="lpClipL"><rect x="-10" y="-10" width="42.3" height="100"/></clipPath>
              <clipPath id="lpClipR"><rect x="31.7" y="-10" width="42.3" height="100"/></clipPath>
            </defs>
            <g id="lpComets" fill="none" stroke-width="2.9" stroke-linejoin="miter" stroke-miterlimit="4" stroke-linecap="butt"></g>
            <g id="lpHeads" fill="currentColor"></g>
          </svg>
        </div>
        <p class="lp-loader-msg" id="lpLoaderMsg">Cargando…</p>
        <div class="lp-progress" id="lpProgress" hidden>
          <div class="lp-progress-track">
            <div class="lp-progress-fill" id="lpProgressFill"></div>
          </div>
          <span class="lp-progress-pct" id="lpProgressPct">0%</span>
        </div>
      </div>`;
    document.body.appendChild(root);
    initAnimation(root);
    return root;
  }

  function initAnimation(root) {
    const svg = root.querySelector('#lpLoaderSvg');
    const comets = root.querySelector('#lpComets');
    const heads = root.querySelector('#lpHeads');
    const dot = root.querySelector('#lpDot');
    if (!svg || !comets || !heads || !dot) return;

    const NS = 'http://www.w3.org/2000/svg';
    const clamp = (x) => Math.min(1, Math.max(0, x));
    const seg = (u, a, b) => clamp((u - a) / (b - a));
    const EXT = 6;
    const BASE = [[32, 14], [18, 38], [28, 38], [32, 30]];
    const unit = (a, b) => {
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    };
    const u0 = unit(BASE[0], [46, 38]);
    const u1 = unit(BASE[3], [36, 38]);
    const PATH = [
      [BASE[0][0] + EXT * u0[0], BASE[0][1] + EXT * u0[1]],
      ...BASE,
      [BASE[3][0] + EXT * u1[0], BASE[3][1] + EXT * u1[1]],
    ];
    const CUM = [0];
    for (let i = 1; i < PATH.length; i++) {
      CUM.push(CUM[i - 1] + Math.hypot(PATH[i][0] - PATH[i - 1][0], PATH[i][1] - PATH[i - 1][1]));
    }
    const L = CUM[CUM.length - 2] - CUM[1];
    const TAIL = 26;
    const N = 48;
    const C = L + 0.5 * TAIL;

    const at = (s) => {
      s = Math.min(Math.max(s + CUM[1], 0), CUM[CUM.length - 1]);
      let i = 1;
      while (i < CUM.length - 1 && s > CUM[i]) i++;
      const k = (s - CUM[i - 1]) / (CUM[i] - CUM[i - 1] || 1);
      return [
        PATH[i - 1][0] + k * (PATH[i][0] - PATH[i - 1][0]),
        PATH[i - 1][1] + k * (PATH[i][1] - PATH[i - 1][1]),
      ];
    };
    const sub = (a, b, mirror) => {
      const pts = [at(a)];
      for (let i = 1; i < CUM.length - 1; i++) {
        const si = CUM[i] - CUM[1];
        if (si > a && si < b) pts.push(PATH[i]);
      }
      pts.push(at(b));
      return 'M' + pts.map(([x, y]) => `${(mirror ? 64 - x : x).toFixed(3)} ${y.toFixed(3)}`).join(' L');
    };

    const segs = [];
    const hd = [];
    for (let c = 0; c < 2; c++) {
      for (let m = 0; m < 2; m++) {
        const g = [];
        for (let i = 0; i < N; i++) {
          const p = document.createElementNS(NS, 'path');
          p.setAttribute('clip-path', m ? 'url(#lpClipR)' : 'url(#lpClipL)');
          comets.appendChild(p);
          g.push(p);
        }
        const h = document.createElementNS(NS, 'circle');
        h.setAttribute('r', '2.15');
        heads.appendChild(h);
        segs.push({ g, m });
        hd.push(h);
      }
    }

    function mixColor(a) {
      // solid mix between track bg and fg of mark
      const light = isLight();
      const BG = light ? [255, 255, 255] : [0, 0, 0];
      const FG = light ? [0, 0, 0] : [255, 255, 255];
      return 'rgb(' + BG.map((b, i) => Math.round(b + (FG[i] - b) * a)).join(',') + ')';
    }

    function frame(u) {
      u = ((u % 1) + 1) % 1;
      segs.forEach((o, idx) => {
        const c = idx >> 1;
        const head = (u + c) * C;
        o.g.forEach((p, i) => {
          const hi = Math.min(head - (i * TAIL) / N + 0.25, L + EXT);
          const lo = Math.max(head - ((i + 1) * TAIL) / N, -EXT);
          if (hi - lo <= 0.001) {
            p.setAttribute('stroke', 'none');
            return;
          }
          p.setAttribute('d', sub(lo, hi, o.m));
          p.setAttribute('stroke', mixColor(Math.pow(1 - (i + 0.5) / N, 1.7)));
          p.setAttribute(
            'stroke-width',
            (2.9 * (0.55 + 0.45 * (1 - i / N)) * Math.min(1, head / 3)).toFixed(3)
          );
        });
        const h = hd[idx];
        const on = head > 0 && head < L + 4;
        const [x, y] = at(Math.min(head, L));
        h.setAttribute('cx', (o.m ? 64 - x : x).toFixed(3));
        h.setAttribute('cy', y.toFixed(3));
        h.setAttribute(
          'r',
          on ? (2.15 * Math.min(1, head / 2.5) * (1 - seg(head, L, L + 4))).toFixed(3) : 0
        );
      });
      const ua = L / C;
      const p = seg(u, ua - 0.05, ua + 0.17);
      const beat = p > 0 && p < 1 ? Math.sin(Math.PI * p) * Math.sin(Math.PI * p) : 0;
      dot.setAttribute('r', (3.5 * (1 + 0.32 * beat)).toFixed(3));
    }

    root._lpFrame = frame;
    try {
      reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {
      reduced = false;
    }
  }

  function startAnim(root) {
    stopAnim();
    if (!root._lpFrame) return;
    if (reduced) {
      root._lpFrame(0.7);
      return;
    }
    const tick = (now) => {
      root._lpFrame((now % LOOP_MS) / LOOP_MS);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function stopAnim() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  const api = {
    show(message, opts = ({} as Record<string, any>)) {
      const root = ensureDom();
      root.classList.toggle('is-light', isLight());
      root.hidden = false;
      root.setAttribute('aria-busy', 'true');
      document.body.classList.add('lp-loading');
      const msg = root.querySelector('#lpLoaderMsg');
      if (msg) msg.textContent = message || (window.LPI18n ? window.LPI18n.t('files.loading') : 'Cargando…');
      const prog = root.querySelector('#lpProgress');
      if (opts.progress != null) {
        prog.hidden = false;
        api.setProgress(opts.progress);
      } else {
        prog.hidden = true;
      }
      startAnim(root);
    },
    setProgress(p) {
      const root = ensureDom();
      const prog = root.querySelector('#lpProgress');
      const fill = root.querySelector('#lpProgressFill');
      const pct = root.querySelector('#lpProgressPct');
      if (!prog || !fill) return;
      prog.hidden = false;
      const v = Math.max(0, Math.min(100, Number(p) || 0));
      fill.style.width = v + '%';
      if (pct) pct.textContent = Math.round(v) + '%';
    },
    setMessage(message) {
      const root = ensureDom();
      const msg = root.querySelector('#lpLoaderMsg');
      if (msg && message) msg.textContent = message;
    },
    hide() {
      const root = document.getElementById('lpLoader');
      if (!root) return;
      root.hidden = true;
      root.setAttribute('aria-busy', 'false');
      document.body.classList.remove('lp-loading');
      stopAnim();
    },
    async wrap(promise, message, opts = {}) {
      api.show(message, opts);
      try {
        return await promise;
      } finally {
        api.hide();
      }
    },
  };

  window.LaunchpadLoader = api;
})();
