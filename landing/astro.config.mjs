import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://launchpad.local',
  output: 'static',
  build: {
    format: 'directory',
    assets: 'assets/site',
  },
  vite: {
    build: {
      assetsInlineLimit: 0,
    },
  },
});
