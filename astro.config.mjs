import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

// El servidor (Rust/Apache) sirve la raíz del repo, así que la página generada se copia a app/index.html.
// El JavaScript lo sigue compilando scripts/build.ts: <script> clásicos, carga bajo demanda y CSP sin inline.
const publicar = {
  name: 'launchpad-publicar',
  hooks: {
    'astro:build:done': ({ dir }) => copyFileSync(fileURLToPath(new URL('app/index.html', dir)), 'app/index.html'),
  },
};

export default defineConfig({
  outDir: './dist',
  compressHTML: false, // conserva los espacios entre elementos en línea
  devToolbar: { enabled: false },
  integrations: [publicar],
});
