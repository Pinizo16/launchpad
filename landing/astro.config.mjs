import { defineConfig } from 'astro/config';

// Los .js van a assets/site/js/ solo en el build de cliente (el de servidor no se publica).
const jsFolder = {
  name: 'js-folder',
  hooks: {
    'astro:build:setup': ({ target, updateConfig }) => {
      if (target !== 'client') return;
      const file = 'assets/site/js/[name].[hash].js';
      updateConfig({ build: { rollupOptions: { output: { entryFileNames: file, chunkFileNames: file } } } });
    },
  },
};

export default defineConfig({
  integrations: [jsFolder],
  site: 'https://launchpad.local',
  output: 'static',
  build: {
    format: 'directory',
    assets: 'assets/site',
  },
  vite: {
    build: {
      assetsInlineLimit: 0,
      rollupOptions: {
        output: {
          // CSS y fuentes en assets/site/css/ y assets/site/fonts/
          assetFileNames: ({ names = [] }) => {
            const file = names[0] ?? '';
            const dir = file.endsWith('.css') ? 'css/' : /\.woff2?$/.test(file) ? 'fonts/' : '';
            return `assets/site/${dir}[name].[hash][extname]`;
          },
        },
      },
    },
  },
});
